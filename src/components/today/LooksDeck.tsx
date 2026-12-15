import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, Check, Loader2, RefreshCw, Sparkles, SlidersHorizontal } from 'lucide-react';
import { useWardrobe } from '../../context/WardrobeContext';
import { ClothingCategory, type ClothingItem, type OutfitSuggestion } from '../../types';
import {
    computeSeasonalLeastWornIds,
    computeWearScore,
    computeWeatherMatch,
    getWardrobeReadiness,
} from '../../services/agents/agentOutputGuards';
import { useMood } from '../../hooks/useMood';
import { useTodayWeather } from '../../hooks/useTodayWeather';
import { useStylistLooks } from '../../hooks/useStylistLooks';
import { readWeather } from '../../services/agents/weatherFit';
import { usePendingWear } from '../../hooks/usePendingWear';
import { picksDoneLine, wearSavedLine } from '../../copy/voice';
import { WearToast } from '../common/WearToast';
import { MirrorCard } from '../picks/MirrorCard';
import { PieceSheet } from '../picks/PieceSheet';
import { SwipeDeck, type SwipeDeckHandle, type SwipeDir } from '../picks/SwipeDeck';
import { daysIdle, buildReelOptions, itemsFromSlots, slotsFromItems, type OutfitSlots, type SlotId } from '../../utils/outfitSlots';
import { wornToday } from '../../utils/wearLog';
import { changedPieces, lookRefFor, weatherKey, type LookEvent, type LookRef } from '../../services/feedback/lookFeedback';

interface DeckState {
    key: string;
    index: number;
    /** Per-look piece swaps made from the piece sheet. */
    overrides: Record<string, Partial<OutfitSlots>>;
    wornLook: number | null;
    /** 👍 / 👎 per look id. */
    thumbs: Record<string, 'up' | 'down'>;
    /** Look whose 👎 reason chips are open. */
    reasonsFor: string | null;
}

const SLOT_LABEL: Partial<Record<ClothingCategory, string>> = {
    [ClothingCategory.Outerwear]: 'Layer',
    [ClothingCategory.Tops]: 'Top',
    [ClothingCategory.Bottoms]: 'Bottom',
    [ClothingCategory.Dresses]: 'Dress',
    [ClothingCategory.Shoes]: 'Shoes',
};

const freshDeck = (key: string): DeckState => ({ key, index: 0, overrides: {}, wornLook: null, thumbs: {}, reasonsFor: null });

interface LooksDeckProps {
    /** Open a look in Tweak mode (the rails), or start from scratch when no slots are given. */
    onTweak: (slots?: OutfitSlots, from?: LookRef) => void;
}

/**
 * Today's default view: the stylist's 3 looks as a stack of mirror cards. Swipe right to wear (4s
 * undo), left to skip (logged as a rejection signal for the Stylist), up to tweak the look on the
 * rails. Tap a piece in the mirror to see it up close, and swap it there for another of the same kind.
 */
export const LooksDeck: React.FC<LooksDeckProps> = ({ onTweak }) => {
    const { clothes, outfits, logSuggestionEvent, logLookEvent } = useWardrobe();
    const [mood] = useMood();
    const { weather, isLoading: weatherLoading } = useTodayWeather();
    const readiness = getWardrobeReadiness(clothes);
    const { looks, isLoading, error, regenerate } = useStylistLooks(mood, readiness.canMakeOutfit ? weather : null);
    const { wear, undo, notify, isPending, logged, notice } = usePendingWear();
    const deckRef = useRef<SwipeDeckHandle>(null);
    // Deck progress belongs to one batch of looks. Keyed on look ids, so a logged wear (which
    // refreshes item data) keeps the stack where it is, while a new batch starts it over.
    const looksKey = looks.map((l) => l.id).join(',');
    const [deck, setDeck] = useState<DeckState>(() => freshDeck(looksKey));
    const current = deck.key === looksKey ? deck : freshDeck(looksKey);
    const { index, overrides, wornLook, thumbs, reasonsFor } = current;
    const updateDeck = (patch: Partial<DeckState>) => setDeck({ ...current, ...patch });

    const options = useMemo(() => buildReelOptions(clothes), [clothes]);
    const dustyDays = useMemo(() => {
        const byId = new Map(clothes.map((c) => [c.id, c]));
        const ids = computeSeasonalLeastWornIds(clothes, outfits, clothes.length);
        return new Map(ids.map((id) => [id, byId.get(id) ? daysIdle(byId.get(id)!) : 0] as const));
    }, [clothes, outfits]);
    const [savedText, setSavedText] = useState<string | undefined>();
    /** The piece open in the sheet: which look, which slot. */
    const [inspecting, setInspecting] = useState<{ lookId: string; slot: SlotId } | null>(null);
    const closeSheet = useCallback(() => setInspecting(null), []);

    const effective = (look: OutfitSuggestion): OutfitSuggestion => {
        const o = overrides[look.id];
        if (!o) return look;
        const items = itemsFromSlots({ ...slotsFromItems(look.items), ...o }, clothes);
        return {
            ...look,
            items,
            weatherMatch: weather ? computeWeatherMatch(items, weather.temperature, readWeather(weather)) : look.weatherMatch,
            wearScore: computeWearScore(items, clothes),
        };
    };

    /** Alternatives of the same kind (a dress swaps for a dress, a bottom for a bottom). */
    const alternatives = (slot: SlotId, current: ClothingItem | undefined): ClothingItem[] =>
        options[slot].filter((o): o is ClothingItem => Boolean(o) && (!current || o!.category === current.category));

    /** Feedback for one suggested look (services/feedback/lookFeedback.ts). */
    const track = (look: OutfitSuggestion, action: LookEvent['action'], extra: Partial<LookEvent> = {}) =>
        logLookEvent({ ...lookRefFor(look, looks.indexOf(look)), action, mood: mood.id, weather: weatherKey(weather), via: 'deck', ...extra });

    // "shown" once per look, when it becomes the top card.
    const shownRef = useRef(new Set<string>());
    const topLook = looks[index];
    useEffect(() => {
        if (!topLook || shownRef.current.has(topLook.id)) return;
        shownRef.current.add(topLook.id);
        logLookEvent({ ...lookRefFor(topLook, index), action: 'shown', mood: mood.id, weather: weatherKey(weather), via: 'deck' });
    }, [topLook, index, mood.id, weather, logLookEvent]);

    const swap = (look: OutfitSuggestion, slot: SlotId, id: string) => {
        const fromId = slotsFromItems(effective(look).items)[slot];
        if (fromId !== id) track(look, 'swapped', { slot, fromId, toId: id });
        updateDeck({ overrides: { ...overrides, [look.id]: { ...overrides[look.id], [slot]: id } } });
    };

    const rate = (look: OutfitSuggestion, value: 'up' | 'down') => {
        const next = { ...thumbs };
        if (thumbs[look.id] === value) {
            delete next[look.id];
            track(look, 'thumb_cleared');
            updateDeck({ thumbs: next, reasonsFor: null });
            return;
        }
        next[look.id] = value;
        track(look, value === 'up' ? 'thumbs_up' : 'thumbs_down');
        updateDeck({ thumbs: next, reasonsFor: value === 'down' ? look.id : null });
    };

    const giveReason = (look: OutfitSuggestion, reason: string) => {
        track(look, 'reason', { reasons: [reason] });
        updateDeck({ reasonsFor: null });
    };

    /** The look whose wear is waiting out the undo window. */
    const pendingWear = useRef<OutfitSuggestion | null>(null);

    const onSwipe = (key: string, dir: SwipeDir) => {
        const lookIndex = looks.findIndex((l) => l.id === key);
        const look = looks[lookIndex];
        if (!look) return;
        const items = effective(look).items;
        const ids = items.map((i) => i.id);
        if (dir === 'up') {
            track(look, 'tweak_opened');
            onTweak(slotsFromItems(items), lookRefFor(look, lookIndex));
            return;
        }
        let worn = wornLook;
        if (dir === 'right') {
            if (wornToday(outfits, ids)) {
                notify('Already logged today.');
            } else {
                setSavedText(wearSavedLine({ items, weather, moodId: mood.id, dustyDays }));
                wear(ids, mood.id, weather);
                track(look, 'wore', { itemIds: ids, changedPieces: changedPieces(look.items.map((i) => i.id), ids) });
                pendingWear.current = look;
                worn = lookIndex;
            }
        }
        if (dir === 'left') {
            void logSuggestionEvent('skipped', ids, mood.id);
            track(look, 'skipped');
        }
        updateDeck({ index: lookIndex + 1, wornLook: worn, reasonsFor: null });
    };

    const showDifferent = async () => {
        const current = looks[index];
        if (current) {
            void logSuggestionEvent('regenerated', effective(current).items.map((i) => i.id), mood.id);
            track(current, 'regenerated');
        }
        await regenerate();
    };

    const remaining = looks.slice(index);
    const done = looks.length > 0 && index >= looks.length;
    const loading = (isLoading || (weatherLoading && !weather)) && looks.length === 0;

    const cards = remaining.map((look, j) => {
        const eff = effective(look);
        return {
            key: look.id,
            node: (
                <MirrorCard
                    look={eff}
                    index={index + j}
                    total={looks.length}
                    onInspect={j === 0 ? (slot) => setInspecting({ lookId: look.id, slot }) : undefined}
                    thumb={thumbs[look.id] ?? null}
                    onThumb={j === 0 ? (v) => rate(look, v) : undefined}
                    reasonsOpen={j === 0 && reasonsFor === look.id}
                    onReason={j === 0 ? (r) => giveReason(look, r) : undefined}
                    onCloseReasons={() => updateDeck({ reasonsFor: null })}
                />
            ),
        };
    });

    let body: React.ReactNode;
    if (clothes.length === 0 || !readiness.canMakeOutfit) {
        body = (
            <div className="h-full flex flex-col items-center justify-center text-center rounded-[30px] border-2 border-dashed border-ink/40 p-6">
                <h2 className="font-display text-2xl font-extrabold text-ink">{clothes.length === 0 ? 'Your closet is empty' : 'Almost there'}</h2>
                <p className="text-sm text-ink/60 mt-2 mb-5">
                    {clothes.length === 0
                        ? 'Add a few pieces and your stylist gets to work.'
                        : `Add ${readiness.missingForOutfit.join(' and ')} and your stylist can start.`}
                </p>
                <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('open-scanner'))} className="h-12 px-6 rounded-full bg-ink text-paper text-sm font-bold">
                    Add clothes
                </button>
            </div>
        );
    } else if (loading) {
        body = (
            <div className="h-full flex flex-col rounded-[30px] bg-white border-2 border-ink p-5" aria-busy="true">
                <div className="flex-1 flex items-center justify-center">
                    <div className="h-[80%] aspect-[0.8] rounded-t-[999px] rounded-b-2xl skeleton" />
                </div>
                <p className="flex items-center justify-center gap-2 text-sm font-semibold text-ink/60">
                    <Loader2 className="w-4 h-4 animate-spin" /> Styling for the best looks…
                </p>
            </div>
        );
    } else if (error && looks.length === 0) {
        body = (
            <div className="h-full flex flex-col items-center justify-center text-center rounded-[30px] border-2 border-dashed border-ink/40 p-6">
                <h2 className="font-display text-2xl font-extrabold text-ink">A little hiccup</h2>
                <p className="text-sm text-ink/60 mt-2 mb-5">{error}</p>
                <button type="button" onClick={() => void regenerate()} className="h-12 px-6 rounded-full bg-ink text-paper text-sm font-bold inline-flex items-center gap-2">
                    <RefreshCw className="w-4 h-4" /> Try again
                </button>
            </div>
        );
    } else if (done || looks.length === 0) {
        body = (
            <div className="h-full flex flex-col items-center justify-center text-center gap-3 rounded-[30px] border-2 border-dashed border-ink p-6 animate-scale-in">
                <h2 className="font-display text-[28px] leading-tight font-extrabold text-ink">
                    {looks.length === 0 ? 'No looks for this mood yet' : 'That’s all three!'}
                </h2>
                <p className="text-sm text-ink/70">
                    {picksDoneLine(wornLook, weather, mood.id)}
                </p>
                <button type="button" onClick={() => void showDifferent()} disabled={isLoading} className="h-12 px-5 rounded-full bg-ink text-paper text-sm font-bold inline-flex items-center gap-2 disabled:opacity-60">
                    {isLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />} Show me more
                </button>
                <button type="button" onClick={() => onTweak()} className="h-11 px-5 rounded-full border-[1.5px] border-ink text-sm font-bold">
                    Build my own
                </button>
            </div>
        );
    } else {
        body = <SwipeDeck ref={deckRef} cards={cards} onSwipe={onSwipe} stamps={{ right: 'WEAR', left: 'SKIP', up: 'TWEAK' }} />;
    }

    // The open piece, only while its look is still the top card.
    const inspectLook = inspecting && looks[index]?.id === inspecting.lookId ? looks[index] : null;
    let sheet: React.ReactNode = null;
    if (inspecting && inspectLook) {
        const eff = effective(inspectLook);
        const itemId = slotsFromItems(eff.items)[inspecting.slot];
        const item = eff.items.find((i) => i.id === itemId);
        if (item) {
            sheet = (
                <PieceSheet
                    item={item}
                    label={SLOT_LABEL[item.category] ?? 'Piece'}
                    alternatives={alternatives(inspecting.slot, item)}
                    stylistPickId={slotsFromItems(inspectLook.items)[inspecting.slot]}
                    onPick={(id) => swap(inspectLook, inspecting.slot, id)}
                    onClose={closeSheet}
                />
            );
        }
    }

    const deckActive = !loading && !done && looks.length > 0 && readiness.canMakeOutfit && !(error && looks.length === 0);

    return (
        <div className="space-y-4">
            <div className="relative h-[clamp(320px,calc(100dvh-380px),560px)]">{body}</div>

            {deckActive && (
                <div className="flex items-center justify-center gap-5 pt-6 [@media(max-height:760px)]:pt-5">
                    <button type="button" onClick={() => deckRef.current?.swipe('left')} aria-label="Skip this look" className="w-[60px] h-[60px] rounded-full border-2 border-ink bg-white text-ink flex items-center justify-center active:scale-95">
                        <X className="w-6 h-6" />
                    </button>
                    <button type="button" onClick={() => deckRef.current?.swipe('up')} aria-label="Tweak this look" className="w-[50px] h-[50px] rounded-full border-2 border-ink bg-paper text-ink flex items-center justify-center active:scale-95">
                        <SlidersHorizontal className="w-5 h-5" />
                    </button>
                    <button type="button" onClick={() => deckRef.current?.swipe('right')} aria-label="Wear this look" className="w-[60px] h-[60px] rounded-full border-2 border-ink bg-lime text-ink flex items-center justify-center active:scale-95 disabled:opacity-50">
                        <Check className="w-6 h-6" />
                    </button>
                </div>
            )}

            {deckActive && (
                <p className="[@media(max-height:760px)]:hidden text-center text-[11px] text-ink/50">
                    Right: wear · Left: skip · Up: tweak · Tap a piece to see or swap it
                </p>
            )}

            {sheet}

            <WearToast isPending={isPending} logged={logged} notice={notice} savedText={savedText} onUndo={() => {
                undo();
                if (pendingWear.current) track(pendingWear.current, 'wear_undone');
                pendingWear.current = null;
                updateDeck({ wornLook: null });
            }} />
        </div>
    );
};
