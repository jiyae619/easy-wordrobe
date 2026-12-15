/**
 * LLM judge for the Stylist eval: rates what the code graders cannot see (does the look go together,
 * would someone wear it). A judge is only trusted once it agrees with people: rate looks on the
 * review page, then the report shows how often the judge's thumbs match yours (agreement()).
 */
import type { ClothingItem } from '../../types';
import { getMoodStyle } from '../../data/moodStyles';
import { itemName } from '../../utils/itemName';
import type { StylistEvalCase } from './cases';

export const JUDGE_VERSION = 'judge-v1';

export type Verdict = 'up' | 'down';

export interface JudgeScore {
    /** 1-5 each. */
    mood: number;
    color: number;
    weather: number;
    wouldWear: number;
    verdict: Verdict;
    note: string;
}

export function buildJudgePrompt(testCase: StylistEvalCase, looks: ClothingItem[][]): string {
    const style = getMoodStyle(testCase.mood.id);
    const weather = testCase.weather.data
        ? `${testCase.weather.data.temperature} °C (feels ${testCase.weather.data.feelsLike} °C), ${testCase.weather.data.condition}`
        : 'unknown';
    const lines = looks.map((items, i) => `Look ${i + 1}: ${items.map((c) => `${itemName(c)} (${c.category})`).join(', ')}`);
    return `You are a strict, experienced fashion stylist reviewing outfits another stylist suggested.

Mood asked for: ${testCase.mood.name}. ${style?.brief ?? testCase.mood.description}
Weather: ${weather}.

${lines.join('\n')}

Rate each look from 1 (bad) to 5 (excellent) on:
- mood: does it read as ${testCase.mood.name} at a glance?
- color: do the colors go together?
- weather: is it sensible for this weather? (3 if the weather is unknown)
- wouldWear: would a typical person happily wear it today?
Then give a verdict: "up" only if you would show this look to a client as is, otherwise "down".
Judge each look on its own. Be strict: a 5 is rare.

Output strictly a JSON array with one object per look, in order, no markdown:
[{"mood":4,"color":3,"weather":5,"wouldWear":4,"verdict":"up","note":"under 15 words on the main strength or problem"}]`;
}

const score = (x: unknown) => {
    const n = Math.round(Number(x));
    return Number.isFinite(n) ? Math.min(5, Math.max(1, n)) : null;
};

/** Parse the judge's answer; returns null for any look it could not read. */
export function parseJudge(raw: unknown, expected: number): Array<JudgeScore | null> {
    const list = Array.isArray(raw) ? raw : [];
    return Array.from({ length: expected }, (_, i) => {
        const r = list[i] as Record<string, unknown> | undefined;
        if (!r || typeof r !== 'object') return null;
        const mood = score(r.mood);
        const color = score(r.color);
        const weather = score(r.weather);
        const wouldWear = score(r.wouldWear);
        const verdict = r.verdict === 'up' || r.verdict === 'down' ? r.verdict : null;
        if (mood === null || color === null || weather === null || wouldWear === null || verdict === null) return null;
        return { mood, color, weather, wouldWear, verdict, note: typeof r.note === 'string' ? r.note.slice(0, 160) : '' };
    });
}

// ------------------------------------------------------------------
// Human ratings (exported from the review page) and judge agreement
// ------------------------------------------------------------------

export interface HumanRating {
    caseId: string;
    source: string;
    lookIndex: number;
    verdict: Verdict;
    reasons?: string[];
}

export const lookKey = (caseId: string, source: string, lookIndex: number) => `${caseId}#${source}#${lookIndex}`;

export interface Agreement {
    /** Looks rated by both a person and the judge. */
    compared: number;
    /** Share of those where the verdicts match. */
    agreement: number;
    /** Cohen's kappa: agreement beyond chance (0 = chance, 1 = perfect). */
    kappa: number;
    /** Person said up, judge said down / the reverse. */
    judgeTooStrict: number;
    judgeTooLenient: number;
}

export function agreement(human: HumanRating[], judge: Map<string, JudgeScore>): Agreement | null {
    const pairs = human
        .map((h) => ({ h: h.verdict, j: judge.get(lookKey(h.caseId, h.source, h.lookIndex))?.verdict }))
        .filter((p): p is { h: Verdict; j: Verdict } => p.j !== undefined);
    if (pairs.length === 0) return null;
    const n = pairs.length;
    const agree = pairs.filter((p) => p.h === p.j).length / n;
    const hUp = pairs.filter((p) => p.h === 'up').length / n;
    const jUp = pairs.filter((p) => p.j === 'up').length / n;
    const chance = hUp * jUp + (1 - hUp) * (1 - jUp);
    return {
        compared: n,
        agreement: agree,
        kappa: chance >= 1 ? 1 : (agree - chance) / (1 - chance),
        judgeTooStrict: pairs.filter((p) => p.h === 'up' && p.j === 'down').length,
        judgeTooLenient: pairs.filter((p) => p.h === 'down' && p.j === 'up').length,
    };
}
