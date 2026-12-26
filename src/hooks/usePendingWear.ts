import { useCallback, useRef, useState } from 'react';
import { useWardrobe } from '../context/WardrobeContext';
import type { WeatherData } from '../types';

const UNDO_WINDOW_MS = 4000;
const SAVE_FAILED = "Couldn't save. Try again.";

/**
 * "Wear it" with a short undo window. The wear is saved at once, so closing the tab keeps it;
 * Undo removes it again. `isPending` is true while Undo is on offer, `logged` just after.
 */
export function usePendingWear() {
    const { logOutfitWear } = useWardrobe();
    const [isPending, setIsPending] = useState(false);
    const [logged, setLogged] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);
    const [onRetry, setOnRetry] = useState<(() => void) | null>(null);
    const undoRef = useRef<(() => void) | null>(null);
    const timerRef = useRef<number | undefined>(undefined);
    const noticeTimerRef = useRef<number | undefined>(undefined);

    /** A short toast with no wear behind it (e.g. "Already logged today."). */
    const notify = useCallback((text: string, retry?: () => void) => {
        window.clearTimeout(noticeTimerRef.current);
        setNotice(text);
        setOnRetry(() => retry ?? null);
        noticeTimerRef.current = window.setTimeout(() => {
            setNotice(null);
            setOnRetry(null);
        }, retry ? 8000 : 2200);
    }, []);

    const wear = useCallback(function run(itemIds: string[], moodId: string, weather: WeatherData | null, date?: Date) {
        window.clearTimeout(noticeTimerRef.current);
        setNotice(null);
        setOnRetry(null);

        const result = logOutfitWear(itemIds, moodId, weather, date);
        if (result.status === 'duplicate') return notify('Already logged today.');
        const retry = () => run(itemIds, moodId, weather, date);
        if (result.status === 'failed') return notify(SAVE_FAILED, retry);

        window.clearTimeout(timerRef.current);
        undoRef.current = result.undo;
        setLogged(false);
        setIsPending(true);
        timerRef.current = window.setTimeout(() => {
            undoRef.current = null;
            setIsPending(false);
            setLogged(true);
            timerRef.current = window.setTimeout(() => setLogged(false), 2200);
        }, UNDO_WINDOW_MS);
        void result.done.then((saved) => {
            if (saved) return;
            if (undoRef.current === result.undo) {
                window.clearTimeout(timerRef.current);
                undoRef.current = null;
                setIsPending(false);
            }
            notify(SAVE_FAILED, retry);
        });
    }, [logOutfitWear, notify]);

    const undo = useCallback(() => {
        window.clearTimeout(timerRef.current);
        undoRef.current?.();
        undoRef.current = null;
        setIsPending(false);
    }, []);

    return { wear, undo, notify, isPending, logged, notice, onRetry };
}
