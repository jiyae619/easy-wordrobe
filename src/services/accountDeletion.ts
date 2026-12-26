import {
    deleteUser,
    EmailAuthProvider,
    reauthenticateWithCredential,
    reauthenticateWithPopup,
    type User,
} from 'firebase/auth';
import { collection, deleteDoc, doc, getDocsFromServer, waitForPendingWrites, writeBatch } from 'firebase/firestore';
import { deleteObject, listAll, ref } from 'firebase/storage';
import { db, storage } from './firebaseConfig';
import { googleProvider } from './authService';
import { clearLocalData } from './localData';

/** Every subcollection the app writes under users/{uid}. A new one must be added here. */
export const USER_COLLECTIONS = [
    'wardrobe', 'outfits', 'settings', 'colorCorrections', 'suggestionEvents', 'insights', 'agentHealth',
] as const;

export type DeletionResult =
    | { ok: true; localCleared: boolean }
    | { ok: false; message: string };

export const needsPassword = (user: User) => user.providerData.some((p) => p.providerId === 'password');

function reauthMessage(err: unknown): string {
    const code = (err as { code?: string })?.code;
    if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') return 'That password doesn’t match. Nothing was deleted.';
    if (code === 'auth/user-mismatch') return 'That’s a different Google account. Nothing was deleted.';
    if (code === 'auth/too-many-requests') return 'Too many tries. Wait a bit, then try again. Nothing was deleted.';
    return 'We couldn’t confirm it’s you. Nothing was deleted.';
}

async function deletePhotos(uid: string): Promise<void> {
    const { items } = await listAll(ref(storage, `wardrobe/${uid}`));
    await Promise.all(items.map((item) => deleteObject(item).catch((err) => {
        if (err?.code !== 'storage/object-not-found') throw err;
    })));
}

async function deleteDocuments(uid: string): Promise<void> {
    for (const name of USER_COLLECTIONS) {
        const { docs } = await getDocsFromServer(collection(db, 'users', uid, name));
        for (let i = 0; i < docs.length; i += 500) {
            const batch = writeBatch(db);
            docs.slice(i, i + 500).forEach((d) => batch.delete(d.ref));
            await batch.commit();
        }
    }
    await deleteDoc(doc(db, 'users', uid));
}

/**
 * Confirm identity, then delete photos, documents, the sign-in account and the local cache.
 * The account is only removed once its data is gone, so a failed run can be repeated.
 */
export async function deleteAccount(user: User, password = ''): Promise<DeletionResult> {
    if (!navigator.onLine) return { ok: false, message: 'You’re offline. Connect to delete your account.' };
    try {
        // Must stay the first await: browsers only allow the popup straight from a click.
        if (needsPassword(user)) {
            await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email ?? '', password));
        } else {
            await reauthenticateWithPopup(user, googleProvider);
        }
    } catch (err) {
        console.error('[deleteAccount] Re-authentication failed:', err);
        return { ok: false, message: reauthMessage(err) };
    }

    let message = 'We couldn’t delete all your photos. Some may be gone; your account is still here. Try again.';
    try {
        // Queued offline writes would otherwise re-create documents after the delete.
        await waitForPendingWrites(db);
        await deletePhotos(user.uid);
        message = 'Your photos were deleted, but some closet data is left. Your account is still here. Try again.';
        await deleteDocuments(user.uid);
        message = 'Your photos and closet were deleted, but your sign-in account wasn’t. Try again.';
        await deleteUser(user);
    } catch (err) {
        console.error('[deleteAccount] Failed:', err);
        return { ok: false, message };
    }
    return { ok: true, localCleared: await clearLocalData(true) };
}
