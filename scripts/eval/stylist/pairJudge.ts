/**
 * Head-to-head judge for the Stylist eval (see src/eval/stylist/pairwise.ts for the design).
 * Claude judges, so the judge is never the model that made the looks. A cheap model (default
 * Claude Haiku 5.5) judges every pair in both orders; pairs it is unsure of, or that flip with the
 * order, go to a stronger model (default Claude Sonnet 5.5). Each look is sent as one small collage
 * of its catalog photos. Verdicts are cached on disk by pair, model and prompt version.
 *
 * Needs ANTHROPIC_API_KEY (or an `ant auth login` profile).
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import Anthropic from '@anthropic-ai/sdk';
import type { ClothingItem } from '../../../src/types';
import type { StylistEvalCase } from '../../../src/eval/stylist/cases';
import {
    PAIRWISE_VERSION, buildPairPrompt, combineOrders, needsEscalation, parsePairAnswer,
    type Pair, type PairVerdict, type RawPairAnswer,
} from '../../../src/eval/stylist/pairwise';
import { Budget, BudgetExceeded } from './budget';

export interface PairJudgeOptions {
    cheapModel: string;
    strongModel: string;
    outDir: string;
    log: (line: string) => void;
    budget: Budget;
}

/** The judge answers one line of JSON; the rest of this cap is room for low-effort thinking. */
const JUDGE_MAX_TOKENS = 800;
/** Generous ceiling on one judge prompt (text plus two collages), used to reserve budget. */
const JUDGE_MAX_INPUT = 3000;

export interface JudgeUsage {
    calls: number;
    inputTokens: number;
    outputTokens: number;
    byModel: Record<string, { calls: number; inputTokens: number; outputTokens: number }>;
}

type Cache = Record<string, PairVerdict>;

/** One low-resolution strip of a look's photos (catalog images are 256 px; tiles are 128 px). */
async function makeCollages(looks: Map<string, ClothingItem[]>, outDir: string): Promise<Map<string, string>> {
    const dir = path.join(outDir, 'collages');
    await fs.mkdir(dir, { recursive: true });
    const result = new Map<string, string>();
    const missing: Array<[string, ClothingItem[]]> = [];
    for (const [key, items] of looks) {
        const file = path.join(dir, `${key}.jpg`);
        try { result.set(key, (await fs.readFile(file)).toString('base64')); } catch { missing.push([key, items]); }
    }
    if (missing.length === 0) return result;
    // Playwright may be installed globally (NODE_PATH), which only require() resolves.
    let chromium: { launch: () => Promise<import('playwright').Browser> };
    try {
        chromium = createRequire(import.meta.url)('playwright').chromium;
    } catch {
        throw new Error('Collages need Playwright with Chromium (npm i -D playwright && npx playwright install chromium).');
    }
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ deviceScaleFactor: 1 });
        for (const [key, items] of missing) {
            const tiles = await Promise.all(items.map(async (c) => {
                const img = await fs.readFile(path.resolve('public', c.imageUrl.replace(/^\//, '')));
                return `<img src="data:image/webp;base64,${img.toString('base64')}">`;
            }));
            await page.setViewportSize({ width: 128 * items.length, height: 128 });
            await page.setContent(`<body style="margin:0;display:flex;background:#fff">${tiles.join('')}</body><style>img{width:128px;height:128px;object-fit:contain}</style>`);
            await page.waitForFunction(() => [...document.images].every((i) => i.complete));
            const shot = await page.screenshot({ type: 'jpeg', quality: 70 });
            await fs.writeFile(path.join(dir, `${key}.jpg`), shot);
            result.set(key, shot.toString('base64'));
        }
    } finally {
        await browser.close();
    }
    return result;
}

const lookId = (ids: string[]) => [...ids].sort().join('+').replace(/[^a-z0-9+-]/gi, '_');

export async function judgePairs(
    pairs: Pair[],
    casesById: Map<string, StylistEvalCase>,
    opts: PairJudgeOptions,
): Promise<{ verdicts: Map<string, PairVerdict>; usage: JudgeUsage; stoppedByBudget: boolean }> {
    const client = new Anthropic();
    const usage: JudgeUsage = { calls: 0, inputTokens: 0, outputTokens: 0, byModel: {} };
    const cacheFile = path.join(opts.outDir, 'pair-verdicts.json');
    let cache: Cache = {};
    try { cache = JSON.parse(await fs.readFile(cacheFile, 'utf8')); } catch { /* first run */ }
    const cacheKey = (p: Pair) => `${PAIRWISE_VERSION}|${opts.cheapModel}|${opts.strongModel}|${p.key}`;

    const itemsOf = (c: StylistEvalCase, ids: string[]) => ids.map((id) => c.wardrobe.items.find((i) => i.id === id)).filter((i): i is ClothingItem => Boolean(i));
    const looks = new Map<string, ClothingItem[]>();
    for (const p of pairs) {
        const c = casesById.get(p.caseId)!;
        looks.set(lookId(p.ai), itemsOf(c, p.ai));
        looks.set(lookId(p.rules), itemsOf(c, p.rules));
    }
    const collages = await makeCollages(looks, opts.outDir);

    async function ask(model: string, c: StylistEvalCase, first: string[], second: string[]): Promise<RawPairAnswer | null> {
        const prompt = buildPairPrompt(c, itemsOf(c, first), itemsOf(c, second));
        const image = (ids: string[]): Anthropic.ImageBlockParam => ({
            type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: collages.get(lookId(ids))! },
        });
        const reserved = opts.budget.reserve(model, JUDGE_MAX_INPUT, JUDGE_MAX_TOKENS);
        let recorded = false;
        try {
            const res = await client.messages.create({
                model,
                max_tokens: JUDGE_MAX_TOKENS,
                output_config: { effort: 'low' },
                messages: [{
                    role: 'user',
                    content: [
                        { type: 'text', text: 'Outfit 1:' }, image(first),
                        { type: 'text', text: 'Outfit 2:' }, image(second),
                        { type: 'text', text: prompt },
                    ],
                }],
            });
            opts.budget.record(model, reserved, res.usage.input_tokens, res.usage.output_tokens);
            recorded = true;
            usage.calls += 1;
            usage.inputTokens += res.usage.input_tokens;
            usage.outputTokens += res.usage.output_tokens;
            const m = (usage.byModel[model] ??= { calls: 0, inputTokens: 0, outputTokens: 0 });
            m.calls += 1;
            m.inputTokens += res.usage.input_tokens;
            m.outputTokens += res.usage.output_tokens;
            if (res.stop_reason === 'refusal' || res.stop_reason === 'max_tokens') {
                opts.log(`judge stopped early (${res.stop_reason}, ${model}, ${c.id})`);
                return null;
            }
            const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('').trim();
            const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
            return parsePairAnswer(JSON.parse(json));
        } catch (e) {
            if (e instanceof Anthropic.AuthenticationError) throw e;
            opts.log(`judge call failed (${model}, ${c.id}): ${(e as Error).message.slice(0, 200)}`);
            return null;
        } finally {
            if (!recorded) opts.budget.record(model, reserved, 0, 0);
        }
    }

    async function bothOrders(model: string, p: Pair) {
        const c = casesById.get(p.caseId)!;
        const [aiFirst, rulesFirst] = await Promise.all([ask(model, c, p.ai, p.rules), ask(model, c, p.rules, p.ai)]);
        return aiFirst && rulesFirst ? combineOrders(aiFirst, rulesFirst) : null;
    }

    const notJudged: PairVerdict = { winner: 'tie', reason: null, decidedBy: 'not judged', consistent: null };
    const verdicts = new Map<string, PairVerdict>();
    let stoppedByBudget = false;
    for (const p of pairs) {
        const cached = cache[cacheKey(p)];
        if (cached) { verdicts.set(p.key, { ...cached, decidedBy: 'cache' }); continue; }
        if (stoppedByBudget) { verdicts.set(p.key, notJudged); continue; }
        try {
            const cheap = await bothOrders(opts.cheapModel, p);
            if (!cheap) { verdicts.set(p.key, notJudged); continue; }
            let verdict: PairVerdict = { winner: cheap.winner, reason: cheap.reason, decidedBy: 'cheap judge', consistent: cheap.consistent, model: opts.cheapModel };
            if (needsEscalation(cheap)) {
                const strong = await bothOrders(opts.strongModel, p);
                if (strong) verdict = { winner: strong.winner, reason: strong.reason, decidedBy: 'strong judge', consistent: cheap.consistent, model: opts.strongModel };
            }
            verdicts.set(p.key, verdict);
            cache[cacheKey(p)] = verdict;
            opts.log(`${p.caseId} #${p.position + 1}: ${verdict.winner} (${verdict.decidedBy})`);
        } catch (e) {
            if (!(e instanceof BudgetExceeded)) throw e;
            opts.log(`budget: ${e.message}; the remaining pairs are left unjudged`);
            stoppedByBudget = true;
            verdicts.set(p.key, notJudged);
        }
    }
    await fs.writeFile(cacheFile, JSON.stringify(cache, null, 2));
    return { verdicts, usage, stoppedByBudget };
}
