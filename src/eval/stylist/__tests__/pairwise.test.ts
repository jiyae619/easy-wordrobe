import { describe, expect, it } from "vitest";
import { STYLIST_EVAL_CASES } from "../cases";
import type { BatchGrade, LookGrade } from "../graders";
import {
    buildPairPrompt, buildPairs, combineOrders, humanMajority, needsEscalation, pairAgreement, pairKey,
    parsePairAnswer, samplePairs, summarizePairs, type PairVerdict,
} from "../pairwise";

const look = (itemIds: string[], pass = true): LookGrade => ({
    itemIds, explanation: "", shapeValid: true, moodMatch: 80, offMoodPieces: 0, highAnchor: true, noTopUnderOuter: false,
    stackedCoats: false, closetGap: [], weatherBreakingPieces: 0, weatherMissing: [], weatherMatch: 80,
    copy: { words: 5, sentences: 1, hasDash: false, namesColor: true, ok: true }, pass, failures: pass ? [] : ["invalid shape"],
});
const batch = (caseId: string, source: "ai" | "rules", looks: LookGrade[], fallback = false): BatchGrade => ({
    caseId, source, lookCount: looks.length, fallback, latencyMs: 0, distinctLooks: looks.length, overlap: 0,
    priorityHonored: null, skippedRespected: null, weatherPatched: null, topAdded: null, looks,
});

describe("head-to-head pairs", () => {
    it("lets code settle same looks and code-check failures, and sends the rest to the judge", () => {
        const pairs = buildPairs(
            [batch("c1", "ai", [look(["a", "b"]), look(["c", "d"]), look(["e", "f"], false), look(["g", "h"])])],
            [batch("c1", "rules", [look(["b", "a"]), look(["x", "y"], false), look(["e", "z"]), look(["g", "i"])])],
        );
        expect(pairs.map((p) => p.codeWinner ?? "judge")).toEqual(["tie", "ai", "rules", "judge"]);
        expect(samplePairs(pairs, 30).map((p) => p.position)).toEqual([3]);
    });

    it("skips cases where the AI fell back to rules", () => {
        expect(buildPairs([batch("c1", "ai", [look(["a"])], true)], [batch("c1", "rules", [look(["b"])])])).toEqual([]);
    });

    it("keys a pair by content, whatever the order of looks or pieces", () => {
        expect(pairKey("c", ["a", "b"], ["c"])).toBe(pairKey("c", ["c"], ["b", "a"]));
        expect(pairKey("c", ["a"], ["b"])).not.toBe(pairKey("d", ["a"], ["b"]));
    });

    it("samples the same pairs every run", () => {
        const pairs = Array.from({ length: 50 }, (_, i) => ({ key: pairKey("c", [`a${i}`], [`b${i}`]), caseId: "c", position: 0, ai: [], rules: [] }));
        expect(samplePairs(pairs, 10)).toEqual(samplePairs([...pairs].reverse(), 10));
    });

    it("counts a win only when it holds in both orders", () => {
        const ans = (better: "1" | "2" | "tie", confident = true) => ({ better, why: "color" as const, confident });
        // AI first: "1" = AI. Rules first: "2" = AI.
        expect(combineOrders(ans("1"), ans("2"))).toMatchObject({ winner: "ai", consistent: true });
        expect(combineOrders(ans("2"), ans("1"))).toMatchObject({ winner: "rules", consistent: true });
        // Picked outfit 1 both times: position bias, not a preference.
        const flip = combineOrders(ans("1"), ans("1"));
        expect(flip).toMatchObject({ winner: "tie", consistent: false });
        expect(needsEscalation(flip)).toBe(true);
        expect(needsEscalation(combineOrders(ans("1", false), ans("2")))).toBe(true);
        expect(needsEscalation(combineOrders(ans("tie"), ans("tie")))).toBe(false);
    });

    it("parses answers strictly and maps unknown reasons to other", () => {
        expect(parsePairAnswer({ better: "2", why: "formality", confident: false })).toEqual({ better: "2", why: "formality", confident: false });
        expect(parsePairAnswer({ better: 1, why: "vibes" })).toEqual({ better: "1", why: "other", confident: true });
        expect(parsePairAnswer({ better: "both" })).toBeNull();
        expect(parsePairAnswer("1")).toBeNull();
    });

    it("keeps captions and sources out of the judge prompt", () => {
        const c = STYLIST_EVAL_CASES[0];
        const prompt = buildPairPrompt(c, c.wardrobe.items.slice(0, 2), c.wardrobe.items.slice(2, 4));
        expect(prompt).not.toMatch(/\bAI\b|rules|baseline/i);
        expect(prompt).toContain(c.mood.name);
    });

    it("measures judge agreement with people's majority pick", () => {
        const human = humanMajority([
            { key: "p1", winner: "ai" }, { key: "p1", winner: "ai" }, { key: "p1", winner: "rules" },
            { key: "p2", winner: "rules" }, { key: "p3", winner: "ai" }, { key: "p3", winner: "rules" },
        ]);
        expect(human.get("p1")).toBe("ai");
        expect(human.get("p3")).toBe("tie");
        const a = pairAgreement(human, new Map([["p1", "ai"], ["p2", "rules"], ["p3", "tie"], ["p4", "ai"]]))!;
        expect(a.compared).toBe(3);
        expect(a.agreement).toBe(1);
        expect(a.kappa).toBe(1);
    });

    it("summarizes wins, ties and who decided", () => {
        const v = (winner: PairVerdict["winner"], decidedBy: PairVerdict["decidedBy"], consistent: boolean | null = true): PairVerdict =>
            ({ winner, reason: winner === "tie" ? null : "color", decidedBy, consistent });
        const s = summarizePairs([v("ai", "cheap judge"), v("rules", "code", null), v("tie", "strong judge", false), v("tie", "not judged", null)]);
        expect(s).toMatchObject({ pairs: 4, decided: 3, aiWins: 1, rulesWins: 1, ties: 1, orderFlips: 1, escalated: 1 });
        expect(s.aiScore).toBeCloseTo(0.5);
    });
});
