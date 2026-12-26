import React from 'react';
import { AlertCircle, Check } from 'lucide-react';

const actionClass = 'px-3 py-1 rounded-full bg-lime text-ink text-xs font-extrabold';

interface WearToastProps {
    isPending: boolean;
    logged: boolean;
    onUndo: () => void;
    /** What to say once saved (contextual, from copy/voice). */
    savedText?: string;
    /** A one-off message with no pending wear (e.g. "Already logged today."). */
    notice?: string | null;
    /** Set when a save failed: offers to try the same wear again. */
    onRetry?: (() => void) | null;
}

/** "Saved · Undo" while the wear can still be undone; also carries failures and one-off notices. */
export const WearToast: React.FC<WearToastProps> = ({ isPending, logged, onUndo, savedText = 'Saved. Looking good!', notice, onRetry }) => {
    if (!isPending && !logged && !notice) return null;
    return (
        <div className="fixed top-6 left-1/2 -translate-x-1/2 z-50 animate-fade-in-up" role="status" aria-live="polite">
            <div className="flex items-center gap-3 px-4 py-3 bg-ink text-paper rounded-full shadow-lg text-sm font-semibold border-2 border-lime">
                {notice ? (
                    <>
                        {onRetry ? <AlertCircle className="w-4 h-4 text-lime" /> : <Check className="w-4 h-4 text-lime" />}
                        {notice}
                        {onRetry && (
                            <button type="button" onClick={onRetry} className={actionClass}>
                                Retry
                            </button>
                        )}
                    </>
                ) : (
                    <>
                        <Check className="w-4 h-4 text-lime" />
                        {savedText}
                        {isPending && (
                            <button type="button" onClick={onUndo} className={actionClass}>
                                Undo
                            </button>
                        )}
                    </>
                )}
            </div>
        </div>
    );
};
