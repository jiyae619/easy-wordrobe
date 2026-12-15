import { describe, expect, it } from 'vitest';
import { changedPieces, summarizeLookEvents, weatherKey, type LookEvent } from '../lookFeedback';

let t = 0;
const ev = (lookId: string, action: LookEvent['action'], extra: Partial<LookEvent & { uid: string }> = {}): LookEvent & { uid: string } => ({
    id: `e${t}`,
    uid: 'u1',
    lookId,
    source: 'ai',
    position: 0,
    suggestedItemIds: ['top', 'bottom', 'shoes'],
    action,
    mood: 'casual',
    weather: 'mild',
    via: 'deck',
    date: new Date(Date.UTC(2026, 11, 15, 8, 0, t++)),
    ...extra,
});

describe('look feedback', () => {
    it('counts changed pieces both ways', () => {
        expect(changedPieces(['a', 'b', 'c'], ['a', 'b', 'c'])).toBe(0);
        expect(changedPieces(['a', 'b', 'c'], ['a', 'b', 'x'])).toBe(1);
        expect(changedPieces(['a', 'b', 'c'], ['a', 'b'])).toBe(1);
        expect(changedPieces(['a', 'b'], ['a', 'b', 'jacket'])).toBe(1);
    });

    it('reads the weather band', () => {
        expect(weatherKey(null)).toBe('none');
        expect(weatherKey({ temperature: 11, feelsLike: 11, condition: 'Rain', humidity: 90, windSpeed: 5, location: 'x' })).toBe('cool-wet');
    });

    it('builds the funnel per look', () => {
        const events = [
            // A: 👍 then worn as is
            ev('A', 'shown'), ev('A', 'thumbs_up'), ev('A', 'wore', { itemIds: ['top', 'bottom', 'shoes'], changedPieces: 0 }),
            // B: 👎 with a reason, a swap, then worn with one change
            ev('B', 'shown', { position: 1 }), ev('B', 'thumbs_down'), ev('B', 'reason', { reasons: ['Colors clash'] }),
            ev('B', 'swapped', { slot: 'top', fromId: 'top', toId: 'top2' }), ev('B', 'wore', { itemIds: ['top2', 'bottom', 'shoes'], changedPieces: 1 }),
            // C: 👍 but skipped; D: worn then undone; E: thumb cleared, skipped
            ev('C', 'shown', { position: 2 }), ev('C', 'thumbs_up'), ev('C', 'skipped'),
            ev('D', 'shown'), ev('D', 'wore', { itemIds: ['top', 'bottom', 'shoes'], changedPieces: 0 }), ev('D', 'wear_undone'),
            ev('E', 'shown'), ev('E', 'thumbs_down'), ev('E', 'thumb_cleared'), ev('E', 'tweak_opened'), ev('E', 'skipped'),
            // Never shown: ignored. Own mix: counted apart.
            ev('F', 'thumbs_up'),
            ev('own-1', 'wore', { source: 'own', position: null, suggestedItemIds: [], via: 'tweak' }),
        ];
        const f = summarizeLookEvents(events);
        expect(f.looksShown).toBe(5);
        expect(f.thumbsUp).toBe(2);
        expect(f.thumbsDown).toBe(1);
        expect(f.thumbsRate).toBeCloseTo(3 / 5);
        expect(f.upShare).toBeCloseTo(2 / 3);
        expect(f.woreAsIs).toBe(1);
        expect(f.woreAfterChanges).toBe(1);
        expect(f.acceptRate).toBeCloseTo(2 / 5);
        expect(f.changedShare).toBeCloseTo(0.5);
        expect(f.avgPiecesChanged).toBe(1);
        expect(f.skipped).toBe(2);
        expect(f.likedButSkipped).toBe(1);
        expect(f.dislikedButWorn).toBe(1);
        expect(f.tweakOpened).toBe(1);
        expect(f.swapsBySlot).toEqual({ top: 1 });
        expect(f.reasons).toEqual({ 'Colors clash': 1 });
        expect(f.ownMixesWorn).toBe(1);
    });

    it('keeps the same look id apart across users', () => {
        const f = summarizeLookEvents([ev('A', 'shown', { uid: 'u1' }), ev('A', 'shown', { uid: 'u2' }), ev('A', 'thumbs_up', { uid: 'u2' })]);
        expect(f.looksShown).toBe(2);
        expect(f.users).toBe(2);
        expect(f.thumbsUp).toBe(1);
    });
});
