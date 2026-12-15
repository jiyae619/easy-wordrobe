/**
 * Head-to-head judging for the Stylist eval: the AI look and the rules-only look for the same case
 * and stack position, shown side by side, and one question: which would you rather wear?
 *
 * Cost and bias controls, in the order they apply:
 *  1. Code decides first. Same pieces = tie; one look fails a code check = the other wins. Only
 *     pairs where both pass reach a model.
 *  2. Every verdict is cached by the pair's pieces, so a pair already judged is never paid for again.
 *  3. Blind: no source labels and no captions, so the better-written explanation can't win.
 *  4. Each pair is judged in both orders; a pick that changes with the order is a tie, not a win.
 *  5. A cheap judge goes first. Pairs it is unsure of, or that flip with the order, go to a
 *     stronger judge.
 * People rate the same pairs on the pairs review page; the judge is trusted only at kappa 0.6+.
 */
import type { ClothingItem } from '../../types';
import { getMoodStyle } from '../../data/moodStyles';
import { itemName } from '../../utils/itemName';
import type { StylistEvalCase } from './cases';
import type { BatchGrade, LookGrade, LookSource } from './graders';

export const PAIRWISE_VERSION = 'pairwise-v1';

/** Why the losing look lost. A short fixed list keeps answers cheap and countable. */
export const PAIR_REASONS = ['color', 'formality', 'mood', 'weather', 'layering', 'plain', 'other'] as const;
export type PairReason = (typeof PAIR_REASONS)[number];

export type PairWinner = LookSource | 'tie';
export type DecidedBy = 'code' | 'cheap judge' | 'strong judge' | 'cache' | 'not judged';

export interface Pair {
    /** Content hash of the two looks (order-independent): the cache and human-rating key. */
    key: string;
    caseId: string;
    position: number;
    ai: string[];
    rules: string[];
    /** Set when code settles the pair without a model. */
    codeWinner?: PairWinner;
    codeReason?: string;
}

export interface PairVerdict {
    winner: PairWinner;
    reason: PairReason | null;
    decidedBy: DecidedBy;
    /** The cheap judge gave the same answer in both orders (null when code or the cache decided). */
    consistent: boolean | null;
    model?: string;
}

const sortedKey = (ids: string[]) => [...ids].sort().join('+');

/** FNV-1a, two seeds: a short stable hash without node:crypto (this file also builds for the browser). */
function hash(text: string): string {
    const fnv = (seed: number) => {
        let h = seed >>> 0;
        for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
        return h.toString(16).padStart(8, '0');
    };
    return fnv(2166136261) + fnv(0x9747b28c);
}

export function pairKey(caseId: string, a: string[], b: string[]): string {
    const [x, y] = [sortedKey(a), sortedKey(b)].sort();
    return hash(`${caseId}|${x}|${y}`);
}

function codeDecision(ai: LookGrade, rules: LookGrade): { winner: PairWinner; reason: string } | null {
    if (sortedKey(ai.itemIds) === sortedKey(rules.itemIds)) return { winner: 'tie', reason: 'same look' };
    if (ai.pass && !rules.pass) return { winner: 'ai', reason: `rules look fails: ${rules.failures.join('; ')}` };
    if (!ai.pass && rules.pass) return { winner: 'rules', reason: `AI look fails: ${ai.failures.join('; ')}` };
    if (!ai.pass && !rules.pass) return { winner: 'tie', reason: 'both fail code checks' };
    return null;
}

/** Pair the AI and rules looks of each case by stack position. */
export function buildPairs(aiBatches: BatchGrade[], rulesBatches: BatchGrade[]): Pair[] {
    const rulesById = new Map(rulesBatches.map((b) => [b.caseId, b]));
    const pairs: Pair[] = [];
    for (const ai of aiBatches) {
        const rules = rulesById.get(ai.caseId);
        if (!rules || ai.fallback) continue;
        const n = Math.min(ai.looks.length, rules.looks.length);
        for (let i = 0; i < n; i += 1) {
            const a = ai.looks[i];
            const r = rules.looks[i];
            const decided = codeDecision(a, r);
            pairs.push({
                key: pairKey(ai.caseId, a.itemIds, r.itemIds),
                caseId: ai.caseId,
                position: i,
                ai: a.itemIds,
                rules: r.itemIds,
                ...(decided ? { codeWinner: decided.winner, codeReason: decided.reason } : {}),
            });
        }
    }
    return pairs;
}

/**
 * The pairs to send to a judge: undecided by code, at most `limit`, picked by a stable hash so the
 * same pairs come back run after run (and people's ratings keep matching).
 */
export function samplePairs(pairs: Pair[], limit: number): Pair[] {
    return pairs
        .filter((p) => !p.codeWinner)
        .sort((a, b) => a.key.localeCompare(b.key))
        .slice(0, limit);
}

/** Judge prompt. "first" / "second" are positions only; the caller maps them back to sources. */
export function buildPairPrompt(testCase: StylistEvalCase, first: ClothingItem[], second: ClothingItem[]): string {
    const style = getMoodStyle(testCase.mood.id);
    const w = testCase.weather.data;
    const weather = w ? `${w.temperature} °C (feels ${w.feelsLike} °C), ${w.condition}` : 'unknown';
    const list = (items: ClothingItem[]) => items.map((c) => `${itemName(c)} (${c.category})`).join(', ');
    return `You are an experienced personal stylist. Two outfits were put together from the same closet for the same day. The images show each outfit's pieces, in the order listed.

Mood asked for: ${testCase.mood.name}. ${style?.brief ?? testCase.mood.description}
Weather: ${weather}.

Outfit 1: ${list(first)}
Outfit 2: ${list(second)}

Which outfit would a typical person rather wear today, given the mood and weather? Judge the outfits only: how the colors work together, whether the pieces share one level of formality, how well it reads as the mood, and whether it suits the weather. More pieces is not better. The order of the outfits is random.

Answer "tie" if they are equally good or equally weak. Set "why" to the main problem of the outfit that lost (for a tie, the main problem of both, or "other"). Set "confident" to false if it is a close call.

Output strictly JSON, no markdown:
{"better":"1"|"2"|"tie","why":"${PAIR_REASONS.join('|')}","confident":true}`;
}

export interface RawPairAnswer {
    better: '1' | '2' | 'tie';
    why: PairReason;
    confident: boolean;
}

export function parsePairAnswer(raw: unknown): RawPairAnswer | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const better = String(r.better ?? '').trim().toLowerCase();
    if (better !== '1' && better !== '2' && better !== 'tie') return null;
    const why = (PAIR_REASONS as readonly string[]).includes(String(r.why)) ? (r.why as PairReason) : 'other';
    return { better, why, confident: r.confident !== false };
}

/**
 * Combine the two orders: `aiFirst` was judged with the AI look as outfit 1, `rulesFirst` with the
 * rules look as outfit 1. A winner must win in both orders; anything else is a tie.
 */
export function combineOrders(aiFirst: RawPairAnswer, rulesFirst: RawPairAnswer): { winner: PairWinner; reason: PairReason; consistent: boolean; confident: boolean } {
    const toSource = (a: RawPairAnswer, firstIs: LookSource): PairWinner =>
        a.better === 'tie' ? 'tie' : (a.better === '1') === (firstIs === 'ai') ? 'ai' : 'rules';
    const x = toSource(aiFirst, 'ai');
    const y = toSource(rulesFirst, 'rules');
    const consistent = x === y;
    return {
        winner: consistent ? x : 'tie',
        reason: aiFirst.why,
        consistent,
        confident: aiFirst.confident && rulesFirst.confident,
    };
}

/** The cheap judge's answer needs a second opinion when it flips with the order or is unsure. */
export const needsEscalation = (c: { consistent: boolean; confident: boolean }) => !c.consistent || !c.confident;

// ------------------------------------------------------------------
// People's picks (pairs review page) and judge agreement
// ------------------------------------------------------------------

export interface HumanPairRating {
    key: string;
    winner: PairWinner;
    rater?: string;
}

/** Majority pick per pair across raters (a split vote is a tie). */
export function humanMajority(ratings: HumanPairRating[]): Map<string, PairWinner> {
    const votes = new Map<string, Record<PairWinner, number>>();
    for (const r of ratings) {
        const v = votes.get(r.key) ?? { ai: 0, rules: 0, tie: 0 };
        v[r.winner] += 1;
        votes.set(r.key, v);
    }
    const out = new Map<string, PairWinner>();
    for (const [key, v] of votes) {
        const top = (Object.entries(v) as Array<[PairWinner, number]>).sort((a, b) => b[1] - a[1]);
        out.set(key, top[0][1] === top[1][1] ? 'tie' : top[0][0]);
    }
    return out;
}

export interface PairAgreement {
    compared: number;
    agreement: number;
    /** Cohen's kappa over ai / rules / tie. */
    kappa: number;
}

export function pairAgreement(human: Map<string, PairWinner>, judge: Map<string, PairWinner>): PairAgreement | null {
    const both = [...human].filter(([k]) => judge.has(k)).map(([k, h]) => ({ h, j: judge.get(k)! }));
    if (both.length === 0) return null;
    const n = both.length;
    const agree = both.filter((p) => p.h === p.j).length / n;
    const classes: PairWinner[] = ['ai', 'rules', 'tie'];
    const chance = classes.reduce((sum, c) => sum + (both.filter((p) => p.h === c).length / n) * (both.filter((p) => p.j === c).length / n), 0);
    return { compared: n, agreement: agree, kappa: chance >= 1 ? 1 : (agree - chance) / (1 - chance) };
}

// ------------------------------------------------------------------
// Summary
// ------------------------------------------------------------------

export interface PairSummary {
    pairs: number;
    decided: number;
    aiWins: number;
    rulesWins: number;
    ties: number;
    /** AI win rate among decided pairs, counting a tie as half. */
    aiScore: number | null;
    byDecider: Record<DecidedBy, number>;
    /** Pairs whose cheap-judge answer flipped with the order (position bias). */
    orderFlips: number;
    escalated: number;
    reasons: Partial<Record<PairReason, number>>;
}

export function summarizePairs(verdicts: PairVerdict[]): PairSummary {
    const decided = verdicts.filter((v) => v.decidedBy !== 'not judged');
    const count = (w: PairWinner) => decided.filter((v) => v.winner === w).length;
    const byDecider = { code: 0, 'cheap judge': 0, 'strong judge': 0, cache: 0, 'not judged': 0 } as Record<DecidedBy, number>;
    const reasons: Partial<Record<PairReason, number>> = {};
    for (const v of verdicts) {
        byDecider[v.decidedBy] += 1;
        if (v.reason && v.winner !== 'tie') reasons[v.reason] = (reasons[v.reason] ?? 0) + 1;
    }
    const aiWins = count('ai');
    const ties = count('tie');
    return {
        pairs: verdicts.length,
        decided: decided.length,
        aiWins,
        rulesWins: count('rules'),
        ties,
        aiScore: decided.length > 0 ? (aiWins + ties / 2) / decided.length : null,
        byDecider,
        orderFlips: verdicts.filter((v) => v.consistent === false).length,
        escalated: byDecider['strong judge'],
        reasons,
    };
}
