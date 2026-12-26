import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WearRecord } from '../../types';

const batch = { set: vi.fn(), update: vi.fn(), delete: vi.fn(), commit: vi.fn(async () => {}) };
vi.mock('../firebaseConfig', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({
    writeBatch: () => batch,
    doc: (_db: unknown, ...path: string[]) => path.join('/'),
    increment: (n: number) => ({ increment: n }),
    arrayRemove: (...v: string[]) => ({ remove: v }),
    arrayUnion: (...v: string[]) => ({ union: v }),
}));

const { firestoreService } = await import('../firestoreService');

const date = new Date('2026-10-05T12:00:00Z');
const record: WearRecord = { id: 'w1', date, outfitItems: ['tee', 'jeans'], mood: 'casual', weather: null };

describe('wear writes', () => {
    beforeEach(() => vi.clearAllMocks());

    it('logs record, counts and "Will try" in one atomic batch', async () => {
        await firestoreService.commitWear('u', record, [{ id: 'tee', lastWorn: date }, { id: 'jeans', lastWorn: date }], ['tee']);
        expect(batch.commit).toHaveBeenCalledTimes(1);
        expect(batch.set).toHaveBeenCalledWith('users/u/outfits/w1', expect.anything());
        expect(batch.update).toHaveBeenCalledWith('users/u/wardrobe/jeans', { wearFrequency: { increment: 1 }, lastWorn: date.toISOString() });
        expect(batch.set).toHaveBeenCalledWith('users/u/settings/preferences', { tryItItemIds: { remove: ['tee'] } }, { merge: true });
    });

    it('undo removes the record and reverses counts, lastWorn and "Will try"', async () => {
        await firestoreService.undoWear('u', 'w1', [{ id: 'tee', lastWorn: null }], ['tee']);
        expect(batch.commit).toHaveBeenCalledTimes(1);
        expect(batch.delete).toHaveBeenCalledWith('users/u/outfits/w1');
        expect(batch.update).toHaveBeenCalledWith('users/u/wardrobe/tee', { wearFrequency: { increment: -1 }, lastWorn: null });
        expect(batch.set).toHaveBeenCalledWith('users/u/settings/preferences', { tryItItemIds: { union: ['tee'] } }, { merge: true });
    });
});
