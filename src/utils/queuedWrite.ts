/** How long a write may take to be refused before the UI stops waiting for it. */
export const WRITE_ACK_MS = 3000;

/**
 * With the offline cache on, a Firestore write's promise only settles when the server answers, so
 * awaiting it with no signal hangs the UI. The SDK has already applied and queued the write locally:
 * wait briefly for a refusal, then carry on. A refusal that arrives later goes to `onLateError`.
 */
export function queued(
    write: Promise<unknown>,
    onLateError: (err: unknown) => void = (err) => console.error('[Sync] A queued write was refused:', err),
): Promise<void> {
    return new Promise((resolve, reject) => {
        let settled = false;
        const carryOn = () => { settled = true; resolve(); };
        const timer = setTimeout(carryOn, WRITE_ACK_MS);
        write.then(
            () => { clearTimeout(timer); carryOn(); },
            (err) => {
                clearTimeout(timer);
                if (settled) return onLateError(err);
                settled = true;
                reject(err);
            },
        );
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            clearTimeout(timer);
            carryOn();
        }
    });
}
