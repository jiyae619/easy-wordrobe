import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queued, WRITE_ACK_MS } from '../queuedWrite';

describe('queued', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal('navigator', { onLine: true });
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });
    const never = () => new Promise<void>(() => {});

    it('does not hang the UI while offline', async () => {
        vi.stubGlobal('navigator', { onLine: false });
        await expect(queued(never())).resolves.toBeUndefined();
    });

    it('stops waiting when the server is silent', async () => {
        const result = queued(never());
        await vi.advanceTimersByTimeAsync(WRITE_ACK_MS);
        await expect(result).resolves.toBeUndefined();
    });

    it('rejects a prompt refusal', async () => {
        await expect(queued(Promise.reject(new Error('denied')))).rejects.toThrow('denied');
    });

    it('still reports a refusal that arrives late', async () => {
        let refuse!: (err: Error) => void;
        const late = vi.fn();
        const result = queued(new Promise<void>((_, reject) => { refuse = reject; }), late);
        await vi.advanceTimersByTimeAsync(WRITE_ACK_MS);
        await result;
        const err = new Error('denied');
        refuse(err);
        await vi.advanceTimersByTimeAsync(0);
        expect(late).toHaveBeenCalledWith(err);
    });
});
