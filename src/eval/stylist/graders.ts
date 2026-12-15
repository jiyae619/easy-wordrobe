/**
 * Code graders for the Stylist eval. Every check is deterministic and uses the same rule tables the
 * app uses (moodFit / weatherFit), so a score here means the same thing as a score on Today.
 *
 * A look PASSES when its shape is valid, no piece is off-mood, it is anchored on a textbook piece for
 * the mood, an outer layer has a top under it, no piece breaks the weather, and it wears what the
 * weather requires (when owned). Mood misses the closet forces (closetGap) are reported, not failed.
 */
import { ClothingCategory, type ClothingItem, type OutfitSuggestion } from '../../types';
import { HIGH_FIT_THRESHOLD, OFF_MOOD_THRESHOLD, itemMoodFit, selectMoodCandidates } from '../../services/agents/moodFit';
import { OFF_WEATHER_THRESHOLD, isCoat, isShelter, itemWeatherFit, readWeather, weatherNeeds } from '../../services/agents/weatherFit';
import { BOOT_TERMS } from '../../data/weatherStyles';
import type { StylistEvalCase } from './cases';

export type LookSource = 'ai' | 'rules';

export interface LookGrade {
    itemIds: string[];
    explanation: string;
    shapeValid: boolean;
    moodMatch: number;
    offMoodPieces: number;
    highAnchor: boolean;
    /** Outer layer over no top (a rain jacket or blazer straight over bare skin). */
    noTopUnderOuter: boolean;
    /** Two coats or jackets at once (a raincoat over a wool coat). */
    stackedCoats: boolean;
    /**
     * The closet itself is short for this mood: it has too few on-mood pieces (so off-mood ones had
     * to be used) or no textbook piece at all. Those misses are reported but do not fail the look:
     * no stylist could do better with this closet.
     */
    closetGap: string[];
    weatherBreakingPieces: number;
    /** What the weather required and the closet had, but the look left out. */
    weatherMissing: string[];
    weatherMatch: number;
    copy: { words: number; sentences: number; hasDash: boolean; namesColor: boolean; ok: boolean };
    pass: boolean;
    failures: string[];
}

export interface BatchGrade {
    caseId: string;
    source: LookSource;
    lookCount: number;
    /** The AI call failed and code-assembled looks were shown instead. */
    fallback: boolean;
    latencyMs: number;
    /** Looks with a set of pieces no other look in the batch has. */
    distinctLooks: number;
    /** Mean piece overlap between pairs of looks (Jaccard, 0 = nothing shared). */
    overlap: number;
    /** A "Wear more" / least-worn piece that suits the mood made it into a look. null = case has none. */
    priorityHonored: boolean | null;
    /** Repeatedly skipped pieces appear at most once across the batch. null = case has none. */
    skippedRespected: boolean | null;
    /** Looks the code had to fix for the weather after the model answered (AI only). */
    weatherPatched: number | null;
    /** Looks where the model put a layer over no top and the code added one (AI only). */
    topAdded: number | null;
    looks: LookGrade[];
}

const text = (c: ClothingItem) => `${c.subcategory} ${(c.aiTags ?? []).join(' ')}`.toLowerCase();
const isBoot = (c: ClothingItem) => c.category === ClothingCategory.Shoes && BOOT_TERMS.some((t) => text(c).includes(t));

export function isValidShape(items: ClothingItem[]): boolean {
    const count = (cat: ClothingCategory) => items.filter((i) => i.category === cat).length;
    const bottoms = count(ClothingCategory.Bottoms);
    const dresses = count(ClothingCategory.Dresses);
    const topLayers = count(ClothingCategory.Tops) + count(ClothingCategory.Outerwear);
    if (count(ClothingCategory.Shoes) > 1) return false;
    if (bottoms === 1 && dresses === 0) return topLayers >= 1;
    if (dresses === 1 && bottoms === 0) return count(ClothingCategory.Tops) === 0;
    return false;
}

export function gradeCopy(explanation: string, items: ClothingItem[]): LookGrade['copy'] {
    const trimmed = explanation.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    const sentences = trimmed ? trimmed.split(/[.!?]+(?:\s|$)/).filter((s) => s.trim()).length : 0;
    const hasDash = /[-‐-―]/.test(trimmed);
    const lower = trimmed.toLowerCase();
    const namesColor = items.some((i) => i.color && lower.includes(i.color.toLowerCase()));
    return { words, sentences, hasDash, namesColor, ok: words > 0 && words <= 20 && sentences <= 2 && !hasDash && namesColor };
}

export function gradeLook(look: OutfitSuggestion, testCase: StylistEvalCase): LookGrade {
    const items = look.items;
    const moodId = testCase.mood.id;
    const conditions = readWeather(testCase.weather.data);
    const { items: candidates } = selectMoodCandidates(testCase.wardrobe.items, moodId, conditions);
    const needs = weatherNeeds(candidates, conditions);
    const shell = items.some((i) => isShelter(i, conditions));

    const moodFits = items.map((i) => itemMoodFit(i, moodId));
    const offMoodPieces = moodFits.filter((f) => f < OFF_MOOD_THRESHOLD).length;
    const highAnchor = moodFits.some((f) => f >= HIGH_FIT_THRESHOLD);
    const candidateFits = candidates.map((c) => itemMoodFit(c, moodId));
    const closetGap: string[] = [];
    // Off-mood pieces only reach the candidates when a group was too thin (selectMoodCandidates).
    if (offMoodPieces > 0 && candidateFits.some((f) => f < OFF_MOOD_THRESHOLD)) closetGap.push('too few on-mood pieces');
    if (!highAnchor && !candidateFits.some((f) => f >= HIGH_FIT_THRESHOLD)) closetGap.push('no textbook piece for the mood');
    const noTopUnderOuter = items.some((i) => i.category === ClothingCategory.Bottoms)
        && items.some((i) => i.category === ClothingCategory.Outerwear)
        && !items.some((i) => i.category === ClothingCategory.Tops);
    const stackedCoats = items.filter(isCoat).length > 1;
    const weatherBreakingPieces = conditions
        ? items.filter((i) => itemWeatherFit(i, conditions, { shell }) < OFF_WEATHER_THRESHOLD).length
        : 0;

    const weatherMissing: string[] = [];
    if (needs.weatherproofOuter.length > 0 && !items.some((i) => needs.weatherproofOuter.some((c) => c.id === i.id))) weatherMissing.push('weatherproof layer');
    else if (needs.outer && candidates.some((c) => c.category === ClothingCategory.Outerwear) && !items.some((i) => i.category === ClothingCategory.Outerwear)) {
        weatherMissing.push('outer layer');
    }
    if (needs.boots.length > 0 && !items.some(isBoot)) weatherMissing.push('boots');

    const shapeValid = isValidShape(items);
    const copy = gradeCopy(look.explanation, items);
    const failures = [
        !shapeValid && 'invalid shape',
        offMoodPieces > 0 && !closetGap.includes('too few on-mood pieces') && `${offMoodPieces} off-mood piece(s)`,
        !highAnchor && !closetGap.includes('no textbook piece for the mood') && 'no textbook piece for the mood',
        noTopUnderOuter && 'outer layer with no top under it',
        stackedCoats && 'two coats at once',
        weatherBreakingPieces > 0 && `${weatherBreakingPieces} piece(s) wrong for the weather`,
        weatherMissing.length > 0 && `missing ${weatherMissing.join(' + ')}`,
    ].filter((f): f is string => Boolean(f));

    return {
        itemIds: items.map((i) => i.id),
        explanation: look.explanation,
        shapeValid,
        moodMatch: look.moodMatch ?? 0,
        offMoodPieces,
        highAnchor,
        noTopUnderOuter,
        stackedCoats,
        closetGap,
        weatherBreakingPieces,
        weatherMissing,
        weatherMatch: look.weatherMatch,
        copy,
        pass: failures.length === 0,
        failures,
    };
}

const jaccard = (a: string[], b: string[]) => {
    const sa = new Set(a);
    const sb = new Set(b);
    const shared = [...sa].filter((x) => sb.has(x)).length;
    const union = new Set([...sa, ...sb]).size;
    return union === 0 ? 0 : shared / union;
};

export function gradeBatch(
    looks: OutfitSuggestion[],
    testCase: StylistEvalCase,
    source: LookSource,
    extra: { latencyMs: number; weatherPatched?: number | null; topAdded?: number | null },
): BatchGrade {
    const graded = looks.map((l) => gradeLook(l, testCase));
    const keys = graded.map((g) => [...g.itemIds].sort().join('+'));
    const distinctLooks = keys.filter((k, i) => keys.indexOf(k) === i && keys.lastIndexOf(k) === i).length;
    let pairs = 0;
    let overlapSum = 0;
    for (let i = 0; i < graded.length; i += 1) {
        for (let j = i + 1; j < graded.length; j += 1) {
            overlapSum += jaccard(graded[i].itemIds, graded[j].itemIds);
            pairs += 1;
        }
    }

    const b = testCase.behavioral;
    const conditions = readWeather(testCase.weather.data);
    const candidateIds = new Set(selectMoodCandidates(testCase.wardrobe.items, testCase.mood.id, conditions).items.map((c) => c.id));
    const used = graded.flatMap((g) => g.itemIds);
    const tryIt = b?.tryItItemIds ?? [];
    const priorityIds = [...tryIt, ...(b?.leastWornItemIds ?? [])].filter((id) => candidateIds.has(id));
    const skippedIds = (b?.deprioritizeItemIds ?? []).filter((id) => !tryIt.includes(id));

    return {
        caseId: testCase.id,
        source,
        lookCount: looks.length,
        fallback: looks.some((l) => l.isFallback) && source === 'ai',
        latencyMs: extra.latencyMs,
        distinctLooks,
        overlap: pairs === 0 ? 0 : overlapSum / pairs,
        priorityHonored: priorityIds.length === 0 ? null : priorityIds.some((id) => used.includes(id)),
        skippedRespected: skippedIds.length === 0 ? null : used.filter((id) => skippedIds.includes(id)).length <= 1,
        weatherPatched: extra.weatherPatched ?? null,
        topAdded: extra.topAdded ?? null,
        looks: graded,
    };
}

// ------------------------------------------------------------------
// Aggregation
// ------------------------------------------------------------------

export interface EvalSummary {
    cases: number;
    looks: number;
    /** Batches that returned 3 looks. */
    fullBatchRate: number;
    fallbackRate: number;
    lookPassRate: number;
    /** Batches where all looks pass. */
    batchPassRate: number;
    avgMoodMatch: number;
    avgWeatherMatch: number;
    weatherBreakRate: number;
    weatherMissingRate: number;
    anchorRate: number;
    noTopRate: number;
    stackedCoatRate: number;
    /** Looks held back by the closet, not the stylist (see LookGrade.closetGap). */
    closetGapRate: number;
    avgDistinct: number;
    avgOverlap: number;
    copyOkRate: number | null;
    priorityHonoredRate: number | null;
    skippedRespectedRate: number | null;
    weatherPatchedRate: number | null;
    topAddedRate: number | null;
    avgLatencyMs: number;
}

const mean = (xs: number[]) => (xs.length === 0 ? 0 : xs.reduce((s, x) => s + x, 0) / xs.length);
const rate = (xs: boolean[]) => mean(xs.map((x) => (x ? 1 : 0)));
const rateOrNull = (xs: Array<boolean | null>) => {
    const known = xs.filter((x): x is boolean => x !== null);
    return known.length === 0 ? null : rate(known);
};

export function summarize(batches: BatchGrade[], { gradeCopyText = true } = {}): EvalSummary {
    const looks = batches.flatMap((b) => b.looks);
    const patched = batches.filter((b) => b.weatherPatched !== null && !b.fallback);
    return {
        cases: batches.length,
        looks: looks.length,
        fullBatchRate: rate(batches.map((b) => b.lookCount === 3)),
        fallbackRate: rate(batches.map((b) => b.fallback)),
        lookPassRate: rate(looks.map((l) => l.pass)),
        batchPassRate: rate(batches.map((b) => b.looks.length > 0 && b.looks.every((l) => l.pass))),
        avgMoodMatch: mean(looks.map((l) => l.moodMatch)),
        avgWeatherMatch: mean(looks.map((l) => l.weatherMatch)),
        weatherBreakRate: rate(looks.map((l) => l.weatherBreakingPieces > 0)),
        weatherMissingRate: rate(looks.map((l) => l.weatherMissing.length > 0)),
        anchorRate: rate(looks.map((l) => l.highAnchor)),
        noTopRate: rate(looks.map((l) => l.noTopUnderOuter)),
        stackedCoatRate: rate(looks.map((l) => l.stackedCoats)),
        closetGapRate: rate(looks.map((l) => l.closetGap.length > 0)),
        avgDistinct: mean(batches.map((b) => b.distinctLooks)),
        avgOverlap: mean(batches.map((b) => b.overlap)),
        copyOkRate: gradeCopyText ? rate(looks.map((l) => l.copy.ok)) : null,
        priorityHonoredRate: rateOrNull(batches.map((b) => b.priorityHonored)),
        skippedRespectedRate: rateOrNull(batches.map((b) => b.skippedRespected)),
        weatherPatchedRate: patched.length === 0 ? null : mean(patched.map((b) => (b.weatherPatched ?? 0) / Math.max(1, b.lookCount))),
        topAddedRate: patched.length === 0 ? null : mean(patched.map((b) => (b.topAdded ?? 0) / Math.max(1, b.lookCount))),
        avgLatencyMs: mean(batches.map((b) => b.latencyMs)),
    };
}
