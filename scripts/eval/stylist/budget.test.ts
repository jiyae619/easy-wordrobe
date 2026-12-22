import { describe, expect, it } from "vitest";
import { Budget, BudgetExceeded } from "./budget";

describe("eval spend cap", () => {
    it("refuses a call whose worst case could cross the cap", () => {
        const b = new Budget("Anthropic", 0.01);
        // Sonnet worst case: 3000 in at $2/M + 800 out at $10/M = $0.014 > $0.01.
        expect(() => b.reserve("claude-sonnet-5-5", 3000, 800)).toThrow(BudgetExceeded);
        expect(b.skipped).toBe(1);
        // Haiku worst case: $0.0007 fits.
        const r = b.reserve("claude-haiku-5-5", 3000, 800);
        b.record("claude-haiku-5-5", r, 1000, 200);
        expect(b.spentUsd).toBeCloseTo(0.0002);
        expect(b.calls).toBe(1);
    });

    it("counts calls in flight against the cap", () => {
        const b = new Budget("Anthropic", 0.001);
        b.reserve("claude-haiku-5-5", 3000, 800); // $0.0007 reserved
        expect(() => b.reserve("claude-haiku-5-5", 3000, 800)).toThrow(BudgetExceeded);
    });

    it("releases the reservation of a failed call without charging it", () => {
        const b = new Budget("Gemini", 0.001);
        const r = b.reserve("gemini-3.5-flash-lite", 1000, 200);
        b.record("gemini-3.5-flash-lite", r, 0, 0);
        expect(b.spentUsd).toBe(0);
        expect(b.calls).toBe(0);
        expect(() => b.reserve("gemini-3.5-flash-lite", 1000, 200)).not.toThrow();
    });

    it("refuses to run a model it has no price for", () => {
        expect(() => new Budget("x", 1).reserve("some-new-model", 1, 1)).toThrow(/No price/);
    });
});
