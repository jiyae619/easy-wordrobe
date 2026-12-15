/**
 * Look feedback: what people do with each suggested look, so the Stylist can be judged on real use
 * and not only on the offline eval (src/eval/stylist).
 *
 * Every event is tied to one suggested look (its id, position in the stack, and whether the AI or the
 * rules built it), so the funnel per look can be rebuilt: shown → 👍/👎 (+ why) → worn as is, worn
 * after swapping pieces, or skipped. Stored per user in Firestore (users/{uid}/lookEvents); read in
 * aggregate with `npm run feedback:report`.
 *
 * Separate from suggestionEvents, which stays the narrow "keeps skipping these pieces" signal the
 * Stylist already uses.
 */
import type { OutfitSuggestion, WeatherData } from '../../types';
import { readWeather } from '../agents/weatherFit';

export type LookEventAction =
    | 'shown'          // the look became the top card
    | 'thumbs_up'
    | 'thumbs_down'
    | 'thumb_cleared'  // tapped the same thumb again
    | 'reason'         // a 👎 reason chip
    | 'swapped'        // one piece swapped (piece sheet on the card, or a rail in Tweak)
    | 'tweak_opened'   // swiped up / tapped Tweak
    | 'locked'         // locked a rail in Tweak
    | 'spun'           // Spin in Tweak
    | 'wore'           // logged as today's outfit
    | 'wear_undone'    // undid that wear within the 4s window
    | 'skipped'        // swiped left
    | 'regenerated';   // "Show me more"

export const THUMBS_DOWN_REASONS = ['Not my style', 'Wrong for the weather', 'Wrong for the mood', 'Colors clash', "Don't like a piece"] as const;
export type ThumbsDownReason = typeof THUMBS_DOWN_REASONS[number];

export type LookSourceKind = 'ai' | 'rules' | 'own';

/** Which suggested look an event is about. `own` = a mix the user built in Tweak from scratch. */
export interface LookRef {
    lookId: string;
    source: LookSourceKind;
    /** 0-based place in the swipe stack (null for own mixes). */
    position: number | null;
    /** The pieces as the stylist suggested them. */
    suggestedItemIds: string[];
}

export interface LookEvent extends LookRef {
    id: string;
    action: LookEventAction;
    mood: string;
    /** cold / cool / mild / hot, plus "-wet" in rain or snow; "none" without a reading. */
    weather: string;
    date: Date;
    /** Where it happened. */
    via: 'deck' | 'tweak';
    /** wore: the pieces actually logged. */
    itemIds?: string[];
    /** wore: pieces that differ from the suggestion (0 = worn exactly as suggested). */
    changedPieces?: number;
    /** swapped / locked: which slot. */
    slot?: string;
    fromId?: string | null;
    toId?: string | null;
    /** reason: the chips tapped. */
    reasons?: string[];
}

export function lookRefFor(look: OutfitSuggestion, position: number): LookRef {
    return {
        lookId: look.id,
        source: look.isFallback ? 'rules' : 'ai',
        position,
        suggestedItemIds: look.items.map((i) => i.id),
    };
}

export function weatherKey(weather: WeatherData | null): string {
    const c = readWeather(weather);
    if (!c) return 'none';
    return `${c.band}${c.wet ? '-wet' : ''}`;
}

/** Pieces in `worn` that were not in the suggestion, or suggested pieces left out (whichever is more). */
export function changedPieces(suggested: string[], worn: string[]): number {
    const s = new Set(suggested);
    const w = new Set(worn);
    const added = [...w].filter((id) => !s.has(id)).length;
    const dropped = [...s].filter((id) => !w.has(id)).length;
    return Math.max(added, dropped);
}

// ------------------------------------------------------------------
// Aggregation (used by the feedback report; pure so it is tested)
// ------------------------------------------------------------------

export interface LookFunnel {
    users: number;
    looksShown: number;
    /** Share of shown looks that got a 👍 or 👎 (last thumb counts). */
    thumbsRate: number;
    thumbsUp: number;
    thumbsDown: number;
    /** 👍 / (👍 + 👎). */
    upShare: number;
    woreAsIs: number;
    woreAfterChanges: number;
    /** Worn in any form / shown. */
    acceptRate: number;
    /** Of worn looks, the share where the user changed at least one piece. */
    changedShare: number;
    avgPiecesChanged: number;
    skipped: number;
    tweakOpened: number;
    /** 👍 looks that were then skipped: liked, not for today. */
    likedButSkipped: number;
    /** 👎 looks that were worn anyway. */
    dislikedButWorn: number;
    swapsBySlot: Record<string, number>;
    reasons: Record<string, number>;
    regenerated: number;
    /** Outfits built from scratch in Tweak and worn (not tied to a suggested look). */
    ownMixesWorn: number;
}

const ratio = (a: number, b: number) => (b === 0 ? 0 : a / b);

/** Funnel over a set of events. Looks are counted once each; a look's last thumb is its thumb. */
export function summarizeLookEvents(events: Array<LookEvent & { uid?: string }>): LookFunnel {
    const byLook = new Map<string, Array<LookEvent & { uid?: string }>>();
    for (const e of events) {
        if (e.source === 'own') continue;
        const key = `${e.uid ?? ''}|${e.lookId}`;
        byLook.set(key, [...(byLook.get(key) ?? []), e]);
    }
    const swapsBySlot: Record<string, number> = {};
    const reasons: Record<string, number> = {};
    let looksShown = 0, thumbsUp = 0, thumbsDown = 0, woreAsIs = 0, woreAfterChanges = 0, piecesChanged = 0;
    let skipped = 0, tweakOpened = 0, likedButSkipped = 0, dislikedButWorn = 0;

    for (const list of byLook.values()) {
        const sorted = [...list].sort((a, b) => a.date.getTime() - b.date.getTime());
        if (!sorted.some((e) => e.action === 'shown')) continue;
        looksShown += 1;
        let thumb: 'up' | 'down' | null = null;
        for (const e of sorted) {
            if (e.action === 'thumbs_up') thumb = 'up';
            else if (e.action === 'thumbs_down') thumb = 'down';
            else if (e.action === 'thumb_cleared') thumb = null;
            else if (e.action === 'swapped' && e.slot) swapsBySlot[e.slot] = (swapsBySlot[e.slot] ?? 0) + 1;
            else if (e.action === 'reason') for (const r of e.reasons ?? []) reasons[r] = (reasons[r] ?? 0) + 1;
        }
        if (thumb === 'up') thumbsUp += 1;
        if (thumb === 'down') thumbsDown += 1;
        const lastWear = sorted.filter((e) => e.action === 'wore' || e.action === 'wear_undone').pop();
        const wore = lastWear?.action === 'wore' ? lastWear : undefined;
        if (wore) {
            const changed = wore.changedPieces ?? changedPieces(wore.suggestedItemIds, wore.itemIds ?? []);
            if (changed === 0) woreAsIs += 1;
            else { woreAfterChanges += 1; piecesChanged += changed; }
            if (thumb === 'down') dislikedButWorn += 1;
        }
        const wasSkipped = sorted.some((e) => e.action === 'skipped');
        if (wasSkipped) skipped += 1;
        if (wasSkipped && thumb === 'up') likedButSkipped += 1;
        if (sorted.some((e) => e.action === 'tweak_opened')) tweakOpened += 1;
    }
    const worn = woreAsIs + woreAfterChanges;
    return {
        users: new Set(events.map((e) => e.uid ?? '')).size,
        looksShown,
        thumbsRate: ratio(thumbsUp + thumbsDown, looksShown),
        thumbsUp,
        thumbsDown,
        upShare: ratio(thumbsUp, thumbsUp + thumbsDown),
        woreAsIs,
        woreAfterChanges,
        acceptRate: ratio(worn, looksShown),
        changedShare: ratio(woreAfterChanges, worn),
        avgPiecesChanged: ratio(piecesChanged, woreAfterChanges),
        skipped,
        tweakOpened,
        likedButSkipped,
        dislikedButWorn,
        swapsBySlot,
        reasons,
        regenerated: events.filter((e) => e.action === 'regenerated').length,
        ownMixesWorn: events.filter((e) => e.source === 'own' && e.action === 'wore').length,
    };
}
