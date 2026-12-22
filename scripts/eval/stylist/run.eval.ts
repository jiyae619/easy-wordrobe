/**
 * Stylist eval runner. Scores the StylistAgent on the catalog eval set (src/eval/stylist/cases.ts)
 * next to the rules-only baseline, and writes a markdown report plus a blind review page.
 *
 *   npm run eval:stylist                       rules-only baseline (no key needed)
 *   GEMINI_API_KEY=... npm run eval:stylist    + the AI stylist (real prompt, real validation)
 *   EVAL_JUDGE=1                               + LLM judge on every look (one extra call per batch)
 *   EVAL_HUMAN=path/to/stylist-ratings.json    + people's thumbs from the review page, and judge agreement
 *   EVAL_CASES=office/professional             only cases whose id contains this text
 *   EVAL_PAIRWISE=1                            + head-to-head AI vs rules, judged by Claude (needs ANTHROPIC_API_KEY)
 *   EVAL_PAIR_LIMIT=30                         most pairs sent to the judge (fixed sample, stable across runs)
 *   EVAL_JUDGE_MODEL=claude-haiku-5-5          cheap judge for every pair
 *   EVAL_JUDGE_STRONG_MODEL=claude-sonnet-5-5  judge for pairs the cheap one is unsure of
 *   EVAL_MAX_USD=1                             spend cap per provider (Gemini, Anthropic); calls that might cross it are not made
 *   EVAL_HUMAN_PAIRS=a.json,b.json             people's picks from out/pairs.html, for judge agreement
 *   EVAL_GEMINI_MODEL=gemini-3.5-flash-lite    model for the stylist and the 1-5 judge
 *   EVAL_DATE=2026-04-15                       "today" for season logic (default fixed, so runs compare)
 *   EVAL_CONCURRENCY=3                         parallel model calls
 *
 * GEMINI_API_KEY is also read from the repo's .env.local / .env. The key goes straight to Google's
 * API from this machine; the app's aiProxy is not involved.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { describe, it, vi } from 'vitest';
import { Budget, capFromEnv } from './budget';

for (const file of ['.env.local', '.env']) {
    try { process.loadEnvFile(path.resolve(file)); } catch { /* optional */ }
}
const KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.EVAL_GEMINI_MODEL || 'gemini-3.5-flash-lite';
/** Separate caps per provider, EVAL_MAX_USD each (default $1). */
const geminiBudget = new Budget('Gemini', capFromEnv());
const claudeBudget = new Budget('Anthropic', capFromEnv());

async function callGemini(prompt: string, temperature: number, maxTokens: number, timeoutMs: number): Promise<string> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;
    const body = {
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature, maxOutputTokens: maxTokens, responseMimeType: 'application/json', thinkingConfig: { thinkingLevel: 'minimal' } },
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        // Worst case: one token per 2 characters of prompt, and the full output cap.
        const reserved = geminiBudget.reserve(MODEL, Math.ceil(prompt.length / 2), maxTokens);
        let recorded = false;
        try {
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-goog-api-key': KEY ?? '' },
                body: JSON.stringify(body),
                signal: controller.signal,
            });
            if (!res.ok) {
                const text = await res.text();
                if (attempt === 0 && (res.status === 429 || res.status >= 500)) { await new Promise((r) => setTimeout(r, 2000)); continue; }
                if (res.status === 400 && /thinking/i.test(text)) { delete (body.generationConfig as Record<string, unknown>).thinkingConfig; continue; }
                throw new Error(`Gemini ${res.status}: ${text.slice(0, 300)}`);
            }
            const json = await res.json() as {
                candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
                usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
            };
            const u = json.usageMetadata ?? {};
            // No usage reported: charge the worst case rather than nothing.
            const known = u.promptTokenCount !== undefined;
            geminiBudget.record(MODEL, reserved, known ? u.promptTokenCount! : Math.ceil(prompt.length / 2),
                known ? (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) : maxTokens);
            recorded = true;
            return (json.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('\n').trim();
        } finally {
            clearTimeout(timer);
            if (!recorded) geminiBudget.record(MODEL, reserved, 0, 0);
        }
    }
    throw new Error('Gemini: no answer after retry');
}

// The Stylist asks the provider registry for its model; point it at Gemini directly.
vi.mock('../../../src/services/vision/providerRegistry', async () => {
    const { extractJsonFromText } = await import('../../../src/services/bedrockClient');
    const provider = {
        id: 'gemini-eval',
        label: 'Gemini (eval, direct)',
        isConfigured: () => Boolean(KEY),
        call: async () => { throw new Error('vision not used in the Stylist eval'); },
        callText: async (req: { prompt: string; temperature?: number; maxTokens?: number }, opts: { timeoutMs?: number }) =>
            extractJsonFromText(await callGemini(req.prompt, req.temperature ?? 0.7, req.maxTokens ?? 1000, opts.timeoutMs ?? 30_000)),
    };
    return { getTextProvider: () => provider, getActiveProvider: () => provider, listProviders: () => [provider], listConfiguredProviders: () => [provider], getProviderById: () => provider };
});

describe('stylist eval', () => {
    it('runs the eval set and writes the report', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const evalDate = process.env.EVAL_DATE || '2026-04-15';
        vi.setSystemTime(new Date(`${evalDate}T12:00:00Z`));

        const { STYLIST_EVAL_CASES, EVAL_SET_VERSION } = await import('../../../src/eval/stylist/cases');
        const { gradeBatch } = await import('../../../src/eval/stylist/graders');
        const { buildJudgePrompt, parseJudge, lookKey, JUDGE_VERSION } = await import('../../../src/eval/stylist/judge');
        const { renderReport, renderReviewHtml, renderPairsHtml } = await import('../../../src/eval/stylist/report');
        const { StylistAgent, buildCodeLooks } = await import('../../../src/services/agents/StylistAgent');
        const { getAgentMetrics } = await import('../../../src/services/agents/agentTelemetry');
        const { extractJsonFromText } = await import('../../../src/services/bedrockClient');
        type SourceRun = import('../../../src/eval/stylist/report').SourceRun;
        type JudgeScore = import('../../../src/eval/stylist/judge').JudgeScore;

        const filter = process.env.EVAL_CASES;
        const cases = STYLIST_EVAL_CASES.filter((c) => !filter || c.id.includes(filter));
        const concurrency = Math.max(1, Number(process.env.EVAL_CONCURRENCY) || 3);
        const silence = vi.spyOn(console, 'log').mockImplementation(() => {});
        const silenceErr = vi.spyOn(console, 'error').mockImplementation(() => {});

        async function pool<T, R>(xs: T[], f: (x: T, i: number) => Promise<R>): Promise<R[]> {
            const out: R[] = new Array(xs.length);
            let next = 0;
            await Promise.all(Array.from({ length: Math.min(concurrency, xs.length) }, async () => {
                while (next < xs.length) { const i = next++; out[i] = await f(xs[i], i); }
            }));
            return out;
        }

        const runs: SourceRun[] = [];
        runs.push({
            source: 'rules',
            batches: cases.map((c) => {
                const t = performance.now();
                const looks = buildCodeLooks(c.wardrobe.items, c.mood, c.weather.data, c.behavioral);
                return gradeBatch(looks, c, 'rules', { latencyMs: performance.now() - t });
            }),
        });

        if (KEY) {
            process.stdout.write(`[stylist eval] AI: ${cases.length} cases on ${MODEL}\n`);
            const batches = await pool(cases, async (c) => {
                const t = performance.now();
                const looks = await StylistAgent.generateOutfitSuggestions(c.wardrobe.items, c.mood, c.weather.data, undefined, c.behavioral);
                const latencyMs = performance.now() - t;
                // The matching validation metric carries how many looks the code fixed for the weather.
                const metric = [...getAgentMetrics()].reverse().find((m) => m.agent === 'stylist' && m.phase === 'validation' && m.ts >= Date.now() - latencyMs - 5);
                const fellBack = looks.some((l) => l.isFallback);
                const weatherPatched = fellBack ? null : Number(metric?.meta?.weatherPatched ?? 0);
                const topAdded = fellBack ? null : Number(metric?.meta?.topAdded ?? 0);
                return gradeBatch(looks, c, 'ai', { latencyMs, weatherPatched, topAdded });
            });
            runs.push({ source: 'ai', batches });
            const fellBack = batches.filter((b) => b.fallback).length;
            if (fellBack > 0) process.stdout.write(`[stylist eval] WARNING: AI fell back to rules on ${fellBack}/${batches.length} cases${fellBack === batches.length ? ' (check GEMINI_API_KEY and the model name)' : ''}\n`);
        } else {
            process.stdout.write('[stylist eval] No GEMINI_API_KEY: rules-only baseline. Set the key to score the AI stylist.\n');
        }

        if (KEY && process.env.EVAL_JUDGE === '1') {
            process.stdout.write('[stylist eval] Judging looks…\n');
            const byId = new Map(cases.map((c) => [c.id, c]));
            for (const run of runs) {
                const judge: Record<string, JudgeScore> = {};
                await pool(run.batches, async (b) => {
                    const c = byId.get(b.caseId)!;
                    const looks = b.looks.map((l) => l.itemIds.map((id) => c.wardrobe.items.find((i) => i.id === id)!).filter(Boolean));
                    if (looks.length === 0) return;
                    try {
                        const raw = JSON.parse(extractJsonFromText(await callGemini(buildJudgePrompt(c, looks), 0, 600, 30_000)));
                        parseJudge(raw, looks.length).forEach((s, i) => { if (s) judge[lookKey(b.caseId, run.source, i)] = s; });
                    } catch (e) {
                        process.stdout.write(`[stylist eval] judge failed on ${b.caseId}: ${(e as Error).message}\n`);
                    }
                });
                run.judge = judge;
            }
        }

        type PairwiseRun = import('../../../src/eval/stylist/report').PairwiseRun;
        let pairwise: PairwiseRun | undefined;
        const aiRun = runs.find((r) => r.source === 'ai');
        if (aiRun && process.env.EVAL_PAIRWISE === '1') {
            const { buildPairs, samplePairs, summarizePairs } = await import('../../../src/eval/stylist/pairwise');
            const { judgePairs } = await import('./pairJudge');
            const cheapModel = process.env.EVAL_JUDGE_MODEL || 'claude-haiku-5-5';
            const strongModel = process.env.EVAL_JUDGE_STRONG_MODEL || 'claude-sonnet-5-5';
            const all = buildPairs(aiRun.batches, runs[0].batches);
            const sample = samplePairs(all, Math.max(1, Number(process.env.EVAL_PAIR_LIMIT) || 30));
            process.stdout.write(`[stylist eval] Head to head: ${all.length} pairs, ${all.filter((p) => p.codeWinner).length} settled by code, ${sample.length} to the judge (${cheapModel} → ${strongModel})\n`);
            const { verdicts, usage, stoppedByBudget } = await judgePairs(sample, new Map(cases.map((c) => [c.id, c])), {
                cheapModel, strongModel, outDir: path.resolve('scripts/eval/stylist/out'), budget: claudeBudget,
                log: (line) => process.stdout.write(`[stylist eval]   ${line}\n`),
            });
            const pairs = all.map((p) => ({
                ...p,
                ...(p.codeWinner
                    ? { winner: p.codeWinner, reason: null, decidedBy: 'code' as const, consistent: null }
                    : verdicts.get(p.key) ?? { winner: 'tie' as const, reason: null, decidedBy: 'not judged' as const, consistent: null }),
            }));
            pairwise = { cheapModel, strongModel, pairs, summary: summarizePairs(pairs), usage: { calls: usage.calls, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, estimatedUsd: claudeBudget.spentUsd } };
            if (stoppedByBudget) process.stdout.write(`[stylist eval] WARNING: Anthropic spend cap reached; some pairs were not judged.\n`);
        } else if (process.env.EVAL_PAIRWISE === '1') {
            process.stdout.write('[stylist eval] Head to head skipped: it needs the AI run (GEMINI_API_KEY).\n');
        }

        const human = process.env.EVAL_HUMAN ? JSON.parse(await fs.readFile(path.resolve(process.env.EVAL_HUMAN), 'utf8')) : [];
        const humanPairs = [];
        for (const file of (process.env.EVAL_HUMAN_PAIRS ?? '').split(',').filter(Boolean)) {
            humanPairs.push(...JSON.parse(await fs.readFile(path.resolve(file), 'utf8')));
        }
        const { PAIRWISE_VERSION } = await import('../../../src/eval/stylist/pairwise');

        let commit = 'unknown';
        try { commit = execSync('git rev-parse --short HEAD').toString().trim(); } catch { /* not a repo */ }
        const stylistSrc = await fs.readFile(path.resolve('src/services/agents/StylistAgent.ts'), 'utf8');
        const meta: Record<string, string> = {
            'Eval set': `\`${EVAL_SET_VERSION}\` (${cases.length} cases${filter ? `, filter "${filter}"` : ''})`,
            Model: KEY ? `\`${MODEL}\`` : 'not run (no GEMINI_API_KEY)',
            Judge: KEY && process.env.EVAL_JUDGE === '1' ? `\`${JUDGE_VERSION}\` on \`${MODEL}\`` : 'off',
            'Head to head': pairwise ? `\`${PAIRWISE_VERSION}\`, ${pairwise.cheapModel} → ${pairwise.strongModel}` : 'off',
            'Spend (list prices)': `Gemini $${geminiBudget.spentUsd.toFixed(4)} in ${geminiBudget.calls} calls${geminiBudget.skipped ? `, ${geminiBudget.skipped} calls skipped by the cap` : ''} · Anthropic $${claudeBudget.spentUsd.toFixed(4)} in ${claudeBudget.calls} calls${claudeBudget.skipped ? `, ${claudeBudget.skipped} calls skipped by the cap` : ''} · cap $${capFromEnv().toFixed(2)} each`,
            'Human ratings': human.length > 0 ? `${human.length} looks` : 'none',
            'Season date': evalDate,
            'Git commit': `\`${commit}\` · StylistAgent.ts sha256 \`${createHash('sha256').update(stylistSrc).digest('hex').slice(0, 12)}\``,
        };
        vi.useRealTimers();
        meta['Run at'] = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
        silence.mockRestore();
        silenceErr.mockRestore();

        const run = { meta, runs, pairwise };
        const dir = path.resolve('scripts/eval/stylist');
        const outDir = path.join(dir, 'out');
        await fs.mkdir(outDir, { recursive: true });
        await fs.writeFile(path.join(outDir, 'results.json'), JSON.stringify(run, null, 2));
        await fs.writeFile(path.join(outDir, 'review.html'), renderReviewHtml(run, path.relative(outDir, path.resolve('public')).split(path.sep).join('/')));
        if (pairwise) await fs.writeFile(path.join(outDir, 'pairs.html'), renderPairsHtml(pairwise, path.relative(outDir, path.resolve('public')).split(path.sep).join('/')));
        const reportName = process.env.EVAL_OUTPUT || (KEY ? `last-report-${MODEL}.md` : 'last-report-rules.md');
        if (!filter) await fs.writeFile(path.join(dir, reportName), renderReport(run, human, humanPairs));
        else await fs.writeFile(path.join(outDir, 'filtered-report.md'), renderReport(run, human, humanPairs));
        process.stdout.write(`[stylist eval] Report: scripts/eval/stylist/${filter ? 'out/filtered-report.md' : reportName}\n[stylist eval] Rate looks: scripts/eval/stylist/out/review.html\n`);
    });
});
