import { clearIndexedDbPersistence, terminate } from 'firebase/firestore';
import { db } from './firebaseConfig';

/** Cache name of the clothing photos kept by the service worker (see vite.config.ts). */
export const PHOTO_CACHE = 'wardrobe-photos';

/** Per-user keys the app keeps outside Firestore. */
const USER_KEY_PREFIXES = ['stylemax-looks:', 'weather-last-coords'];

/**
 * Remove this user's cached data from the device. Firestore is unusable afterwards,
 * so the caller reloads the page. Resolves false if something could not be cleared
 * (usually another open tab holding the cache).
 */
export async function clearLocalData(everything = false): Promise<boolean> {
    let cleared = true;
    const step = async (run: () => unknown) => {
        try {
            await run();
        } catch (err) {
            cleared = false;
            console.error('[localData] Failed to clear:', err);
        }
    };
    await step(async () => {
        await terminate(db);
        await clearIndexedDbPersistence(db);
    });
    await step(() => ('caches' in globalThis ? caches.delete(PHOTO_CACHE) : undefined));
    await step(() => {
        if (everything) localStorage.clear();
        else Object.keys(localStorage)
            .filter((key) => USER_KEY_PREFIXES.some((p) => key.startsWith(p)))
            .forEach((key) => localStorage.removeItem(key));
        sessionStorage.clear();
    });
    return cleared;
}
