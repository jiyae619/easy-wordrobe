import {
    collection,
    doc,
    getDocs,
    getDoc,
    setDoc,
    updateDoc,
    deleteDoc,
    writeBatch,
    query,
    where,
    orderBy,
    limit,
    increment,
    arrayUnion,
    arrayRemove,
} from 'firebase/firestore';
import { db } from './firebaseConfig';
import { queued } from '../utils/queuedWrite';
import type { ClothingItem, WearRecord, ColorCorrection, SuggestionEvent } from '../types';

/** Cached Insights nudge copy — only the LLM output is stored; analytics are recomputed in code. */
export interface InsightsCache {
    /** The 3 behavioral nudge strings from BehavioralAgent. */
    nudges: string[];
    /** Fingerprint of the inputs the nudges were generated from (season + wear state). */
    signature: string;
    /** ISO timestamp the nudges were generated. */
    computedAt: string;
}

// ==========================================
// Helper: Serialize/deserialize dates
// ==========================================

function serializeItem(item: ClothingItem): Record<string, any> {
    return {
        ...item,
        lastWorn: item.lastWorn ? item.lastWorn.toISOString() : null,
        dateAdded: item.dateAdded.toISOString(),
    };
}

function deserializeItem(data: Record<string, any>): ClothingItem {
    return {
        ...data,
        lastWorn: data.lastWorn ? new Date(data.lastWorn) : null,
        dateAdded: new Date(data.dateAdded),
    } as ClothingItem;
}

function serializeOutfit(record: WearRecord): Record<string, any> {
    return {
        ...record,
        date: record.date.toISOString(),
    };
}

function deserializeOutfit(data: Record<string, any>): WearRecord {
    return {
        ...data,
        date: new Date(data.date),
        // A record saved without its pieces must not crash the Style Log
        outfitItems: Array.isArray(data.outfitItems) ? data.outfitItems : [],
    } as WearRecord;
}

// ==========================================
// User Settings type
// ==========================================

export interface UserSettings {
    bookmarkedItems: string[];
    /** Item IDs the user tapped "Try it" on from the Insights page */
    tryItItemIds?: string[];
    gender?: string;
    height?: string;
    weight?: string;
    preferredVibe?: string;
    /** Manual weather city (from SUPPORTED_CITIES); used when geolocation is unavailable. */
    city?: string;
}

const DEFAULT_SETTINGS: UserSettings = {
    bookmarkedItems: [],
    tryItItemIds: [],
};

/** A worn piece and the lastWorn value to store for it. */
export interface WornItem {
    id: string;
    lastWorn: Date | null;
}

// ==========================================
// Firestore Service
// ==========================================

export const firestoreService = {
    // ------ Wardrobe (ClothingItem) ------

    async getWardrobe(uid: string): Promise<ClothingItem[]> {
        const snapshot = await getDocs(collection(db, 'users', uid, 'wardrobe'));
        return snapshot.docs.map((doc) => deserializeItem(doc.data()));
    },

    async addClothingItem(uid: string, item: ClothingItem): Promise<void> {
        const docRef = doc(db, 'users', uid, 'wardrobe', item.id);
        await queued(setDoc(docRef, serializeItem(item)));
    },

    /** Add many items in one atomic batch (starter-picker accepts) — all or nothing. */
    async addClothingItems(uid: string, items: ClothingItem[]): Promise<void> {
        if (items.length === 0) return;
        const batch = writeBatch(db);
        for (const item of items) {
            batch.set(doc(db, 'users', uid, 'wardrobe', item.id), serializeItem(item));
        }
        await queued(batch.commit());
    },

    async updateClothingItem(uid: string, itemId: string, updates: Partial<ClothingItem>): Promise<void> {
        const docRef = doc(db, 'users', uid, 'wardrobe', itemId);
        // Serialize date fields if present
        const serialized: Record<string, any> = { ...updates };
        if (updates.lastWorn !== undefined) {
            serialized.lastWorn = updates.lastWorn ? updates.lastWorn.toISOString() : null;
        }
        if (updates.dateAdded !== undefined) {
            serialized.dateAdded = updates.dateAdded.toISOString();
        }
        await queued(updateDoc(docRef, serialized));
    },

    async deleteClothingItem(uid: string, itemId: string): Promise<void> {
        const docRef = doc(db, 'users', uid, 'wardrobe', itemId);
        await queued(deleteDoc(docRef));
    },

    // ------ Color corrections (eval / fine-tune dataset) ------

    /** Append one {AI → user} color correction. Per-user collection (multi-tenant isolation). */
    async logColorCorrection(uid: string, correction: ColorCorrection): Promise<void> {
        const docRef = doc(db, 'users', uid, 'colorCorrections', correction.id);
        await queued(setDoc(docRef, { ...correction, createdAt: correction.createdAt.toISOString() }));
    },

    // ------ Outfits (WearRecord) ------

    async getOutfits(uid: string): Promise<WearRecord[]> {
        const snapshot = await getDocs(collection(db, 'users', uid, 'outfits'));
        return snapshot.docs.map((doc) => deserializeOutfit(doc.data()));
    },

    /**
     * Wear records from the last `days` days only (dates are stored as ISO strings, which sort
     * lexicographically = chronologically). Bounds the read so a heavy user's full history isn't
     * pulled every login — every current consumer (insights = 21d, timeline = 7d) fits this window.
     */
    async getRecentOutfits(uid: string, days: number): Promise<WearRecord[]> {
        const since = new Date();
        since.setDate(since.getDate() - days);
        const q = query(
            collection(db, 'users', uid, 'outfits'),
            where('date', '>=', since.toISOString()),
            orderBy('date', 'desc'),
        );
        const snapshot = await getDocs(q);
        return snapshot.docs.map((doc) => deserializeOutfit(doc.data()));
    },

    async addOutfit(uid: string, record: WearRecord): Promise<void> {
        const docRef = doc(db, 'users', uid, 'outfits', record.id);
        await queued(setDoc(docRef, serializeOutfit(record)));
    },

    /** Log a wear in one atomic batch: the outfit record, each piece's count, and the "Will try" list. */
    async commitWear(uid: string, record: WearRecord, items: WornItem[], tried: string[]): Promise<void> {
        const batch = writeBatch(db);
        batch.set(doc(db, 'users', uid, 'outfits', record.id), serializeOutfit(record));
        for (const item of items) {
            batch.update(doc(db, 'users', uid, 'wardrobe', item.id), {
                wearFrequency: increment(1),
                lastWorn: item.lastWorn?.toISOString() ?? null,
            });
        }
        if (tried.length > 0) {
            batch.set(doc(db, 'users', uid, 'settings', 'preferences'), { tryItItemIds: arrayRemove(...tried) }, { merge: true });
        }
        await batch.commit();
    },

    /** Reverse commitWear. `items` carry the lastWorn value to restore. */
    async undoWear(uid: string, outfitId: string, items: WornItem[], tried: string[]): Promise<void> {
        const batch = writeBatch(db);
        batch.delete(doc(db, 'users', uid, 'outfits', outfitId));
        for (const item of items) {
            batch.update(doc(db, 'users', uid, 'wardrobe', item.id), {
                wearFrequency: increment(-1),
                lastWorn: item.lastWorn?.toISOString() ?? null,
            });
        }
        if (tried.length > 0) {
            batch.set(doc(db, 'users', uid, 'settings', 'preferences'), { tryItItemIds: arrayUnion(...tried) }, { merge: true });
        }
        await batch.commit();
    },

    /** Mark or unmark a worn outfit as a favorite (single-field update on the existing doc). */
    async setOutfitFavorite(uid: string, outfitId: string, favorite: boolean): Promise<void> {
        const docRef = doc(db, 'users', uid, 'outfits', outfitId);
        await queued(updateDoc(docRef, { favorite }));
    },

    async deleteAllOutfits(uid: string): Promise<void> {
        const snapshot = await getDocs(collection(db, 'users', uid, 'outfits'));
        const batch = writeBatch(db);
        snapshot.docs.forEach(d => batch.delete(d.ref));
        if (!snapshot.empty) await queued(batch.commit());
    },

    // ------ User Settings ------

    async getUserSettings(uid: string): Promise<UserSettings> {
        const docRef = doc(db, 'users', uid, 'settings', 'preferences');
        const snapshot = await getDoc(docRef);
        if (snapshot.exists()) {
            return snapshot.data() as UserSettings;
        }
        return DEFAULT_SETTINGS;
    },

    async updateUserSettings(uid: string, updates: Partial<UserSettings>): Promise<void> {
        // A merge write creates or updates, without a read that would fail offline.
        await queued(setDoc(doc(db, 'users', uid, 'settings', 'preferences'), updates, { merge: true }));
    },

    async addTryItItem(uid: string, itemId: string): Promise<string[]> {
        const settings = await this.getUserSettings(uid);
        const current = settings.tryItItemIds ?? [];
        if (current.includes(itemId)) return current;
        const updated = [...current, itemId];
        await this.updateUserSettings(uid, { tryItItemIds: updated });
        return updated;
    },

    async removeTryItItem(uid: string, itemId: string): Promise<string[]> {
        const settings = await this.getUserSettings(uid);
        const updated = (settings.tryItItemIds ?? []).filter(id => id !== itemId);
        await this.updateUserSettings(uid, { tryItItemIds: updated });
        return updated;
    },

    // ------ Suggestion events (rejection signal) ------

    async logSuggestionEvent(uid: string, event: SuggestionEvent): Promise<void> {
        const docRef = doc(db, 'users', uid, 'suggestionEvents', event.id);
        await queued(setDoc(docRef, { ...event, date: event.date.toISOString() }));
    },

    async getRecentSuggestionEvents(uid: string, days: number): Promise<SuggestionEvent[]> {
        const since = new Date();
        since.setDate(since.getDate() - days);
        const q = query(
            collection(db, 'users', uid, 'suggestionEvents'),
            where('date', '>=', since.toISOString()),
            orderBy('date', 'desc'),
        );
        const snapshot = await getDocs(q);
        return snapshot.docs.map((d) => {
            const data = d.data();
            return { ...data, date: new Date(data.date) } as SuggestionEvent;
        });
    },

    // ------ Insights cache (LLM nudge copy) ------

    /** Read the cached Insights nudges, or null if none stored yet. */
    async getInsightsCache(uid: string): Promise<InsightsCache | null> {
        const snapshot = await getDoc(doc(db, 'users', uid, 'insights', 'latest'));
        return snapshot.exists() ? (snapshot.data() as InsightsCache) : null;
    },

    /** Persist freshly generated Insights nudges so the next visit skips the Bedrock call. */
    async saveInsightsCache(uid: string, nudges: string[], signature: string): Promise<void> {
        await queued(setDoc(doc(db, 'users', uid, 'insights', 'latest'), {
            nudges,
            signature,
            computedAt: new Date().toISOString(),
        } satisfies InsightsCache));
    },

    // ------ Agent health telemetry (daily aggregate) ------

    /**
     * Increment per-agent daily counters (total / fallback / parse errors) so agent health —
     * chiefly the fallback rate — is observable in production. One small doc per user per day,
     * updated with atomic increments; best-effort (never blocks UX).
     */
    async recordAgentHealth(uid: string, dateKey: string, counts: Record<string, number>): Promise<void> {
        const fields: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(counts)) {
            if (value > 0) fields[key] = increment(value);
        }
        if (Object.keys(fields).length === 0) return;
        await queued(setDoc(doc(db, 'users', uid, 'agentHealth', dateKey), fields, { merge: true }));
    },

    // ------ Migration: localStorage → Firestore ------

    async migrateFromLocalStorage(uid: string): Promise<{ migratedItems: number; migratedOutfits: number }> {
        let migratedItems = 0;
        let migratedOutfits = 0;

        // Offline, an empty cache looks like a new user and would overwrite newer cloud data later.
        if (navigator.onLine === false) return { migratedItems: 0, migratedOutfits: 0 };

        // Check if user already has data in Firestore. One doc answers "any?" — reading the whole
        // closet here doubled every returning user's login read (getWardrobe fetches it again next).
        const existingItems = await getDocs(query(collection(db, 'users', uid, 'wardrobe'), limit(1)));
        if (!existingItems.empty) {
            // User already has cloud data — skip migration
            return { migratedItems: 0, migratedOutfits: 0 };
        }

        // Migrate wardrobe items
        const clothesRaw = localStorage.getItem('wardrobe_clothes');
        if (clothesRaw) {
            try {
                const items: any[] = JSON.parse(clothesRaw);
                const batch = writeBatch(db);
                for (const item of items) {
                    const docRef = doc(db, 'users', uid, 'wardrobe', item.id);
                    batch.set(docRef, {
                        ...item,
                        lastWorn: item.lastWorn || null,
                        dateAdded: item.dateAdded || new Date().toISOString(),
                    });
                    migratedItems++;
                }
                await queued(batch.commit());
            } catch (e) {
                console.error('[Migration] Failed to migrate wardrobe items:', e);
            }
        }

        // Migrate outfits
        const outfitsRaw = localStorage.getItem('wardrobe_outfits');
        if (outfitsRaw) {
            try {
                const outfits: any[] = JSON.parse(outfitsRaw);
                const batch = writeBatch(db);
                for (const outfit of outfits) {
                    const docRef = doc(db, 'users', uid, 'outfits', outfit.id);
                    batch.set(docRef, outfit);
                    migratedOutfits++;
                }
                await queued(batch.commit());
            } catch (e) {
                console.error('[Migration] Failed to migrate outfits:', e);
            }
        }

        // Migrate bookmarks
        const bookmarksRaw = localStorage.getItem('wardrobe_bookmarks');
        if (bookmarksRaw) {
            try {
                const bookmarks: string[] = JSON.parse(bookmarksRaw);
                if (bookmarks.length > 0) {
                    await this.updateUserSettings(uid, { bookmarkedItems: bookmarks });
                }
            } catch (e) {
                console.error('[Migration] Failed to migrate bookmarks:', e);
            }
        }

        console.log(`[Migration] Migrated ${migratedItems} items, ${migratedOutfits} outfits to Firestore`);
        return { migratedItems, migratedOutfits };
    },
};
