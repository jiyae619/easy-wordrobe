import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from 'firebase/auth';

const calls: string[] = [];
const step = (name: string) => vi.fn(async () => { calls.push(name); });
const reauthPassword = step('reauth');
const reauthPopup = step('reauth-popup');
const deleteUser = step('deleteUser');
const deleteObject = step('photo');
const commit = step('docs');
const clearLocalData = vi.fn(async () => { calls.push('clearLocal'); return true; });
const read: string[] = [];

vi.mock('../firebaseConfig', () => ({ db: {}, storage: {} }));
vi.mock('../authService', () => ({ googleProvider: {} }));
vi.mock('../localData', () => ({ clearLocalData }));
vi.mock('firebase/auth', () => ({
    deleteUser,
    reauthenticateWithCredential: reauthPassword,
    reauthenticateWithPopup: reauthPopup,
    EmailAuthProvider: { credential: vi.fn() },
}));
vi.mock('firebase/firestore', () => ({
    collection: (_db: unknown, ...path: string[]) => path.join('/'),
    doc: (_db: unknown, ...path: string[]) => path.join('/'),
    deleteDoc: step('userDoc'),
    getDocsFromServer: vi.fn(async (path: string) => { read.push(path); return { docs: [{ ref: `${path}/1` }] }; }),
    waitForPendingWrites: step('flush'),
    writeBatch: () => ({ delete: vi.fn(), commit }),
}));
vi.mock('firebase/storage', () => ({
    ref: vi.fn(),
    listAll: vi.fn(async () => ({ items: [{}] })),
    deleteObject,
}));

const { deleteAccount, USER_COLLECTIONS } = await import('../accountDeletion');
const user = (providerId: string) => ({ uid: 'u', email: 'a@example.test', providerData: [{ providerId }] }) as unknown as User;

describe('deleteAccount', () => {
    beforeEach(() => {
        calls.length = 0;
        read.length = 0;
        vi.clearAllMocks();
        vi.stubGlobal('navigator', { onLine: true });
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    it('confirms identity first, and removes the sign-in only after all data', async () => {
        expect(await deleteAccount(user('password'), 'pw')).toEqual({ ok: true, localCleared: true });
        expect(calls).toEqual(['reauth', 'flush', 'photo', ...USER_COLLECTIONS.map(() => 'docs'), 'userDoc', 'deleteUser', 'clearLocal']);
        expect(read).toEqual(USER_COLLECTIONS.map((name) => `users/u/${name}`));
    });

    it('re-authenticates Google users with the popup', async () => {
        await deleteAccount(user('google.com'));
        expect(calls[0]).toBe('reauth-popup');
    });

    it('deletes nothing when identity is not confirmed', async () => {
        reauthPassword.mockRejectedValueOnce({ code: 'auth/wrong-password' });
        const result = await deleteAccount(user('password'), 'bad');
        expect(result).toMatchObject({ ok: false, message: expect.stringContaining('Nothing was deleted') });
        expect(calls).toEqual([]);
    });

    it('deletes nothing when offline', async () => {
        vi.stubGlobal('navigator', { onLine: false });
        expect((await deleteAccount(user('password'), 'pw')).ok).toBe(false);
        expect(calls).toEqual([]);
    });

    it('keeps the account and says what is left when the data delete fails', async () => {
        commit.mockRejectedValueOnce(new Error('denied'));
        const result = await deleteAccount(user('password'), 'pw');
        expect(result).toMatchObject({ ok: false, message: expect.stringContaining('some closet data is left') });
        expect(deleteUser).not.toHaveBeenCalled();
        expect(clearLocalData).not.toHaveBeenCalled();
    });
});
