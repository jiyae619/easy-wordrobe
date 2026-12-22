/**
 * Spend guard for the Stylist eval. Each provider (Gemini for the stylist, Anthropic for the judge)
 * gets its own cap, EVAL_MAX_USD (default $1), checked before every call against the worst case
 * that call could cost. A call that might cross the cap is not made.
 */

/** List prices, US$ per million tokens: [input, output]. Thinking tokens bill as output. */
export const PRICES: Record<string, [number, number]> = {
    'gemini-3.5-flash-lite': [0.3, 2.5],
    'claude-haiku-5-5': [0.1, 0.5],
    'claude-sonnet-5-5': [2, 10],
    'claude-opus-5-5': [4, 20],
};

export class BudgetExceeded extends Error {}

export class Budget {
    spentUsd = 0;
    calls = 0;
    inputTokens = 0;
    outputTokens = 0;
    skipped = 0;
    constructor(readonly label: string, readonly capUsd: number) {}

    static priceOf(model: string): [number, number] {
        const p = PRICES[model];
        if (!p) throw new Error(`No price for ${model}: add it to scripts/eval/stylist/budget.ts so the spend cap can work.`);
        return p;
    }

    /** Throws BudgetExceeded when a call of this size might cross the cap. Reserved money counts as spent until record(). */
    reserve(model: string, maxInputTokens: number, maxOutputTokens: number): number {
        const [i, o] = Budget.priceOf(model);
        const worst = (maxInputTokens * i + maxOutputTokens * o) / 1e6;
        if (this.spentUsd + this.reserved + worst > this.capUsd) {
            this.skipped += 1;
            throw new BudgetExceeded(`${this.label} cap $${this.capUsd.toFixed(2)} reached ($${this.spentUsd.toFixed(4)} spent)`);
        }
        this.reserved += worst;
        return worst;
    }

    /** Settle a reservation: release `reservedUsd` and add the real cost (0 tokens if the call failed). */
    record(model: string, reservedUsd: number, inputTokens: number, outputTokens: number): void {
        const [i, o] = Budget.priceOf(model);
        this.reserved = Math.max(0, this.reserved - reservedUsd);
        if (inputTokens === 0 && outputTokens === 0) return;
        this.calls += 1;
        this.inputTokens += inputTokens;
        this.outputTokens += outputTokens;
        this.spentUsd += (inputTokens * i + outputTokens * o) / 1e6;
    }

    private reserved = 0;
}

export const capFromEnv = () => {
    const n = Number(process.env.EVAL_MAX_USD);
    return Number.isFinite(n) && n > 0 ? n : 1;
};
