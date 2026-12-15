/**
 * Stylist eval set: the cases the StylistAgent is scored on offline.
 *
 * Wardrobes are built only from the starter catalog (data/starterCatalog.ts): 85 rendered photos
 * whose category, color, season and mood tags are hand-written, so no intake error leaks into the
 * Stylist's score. Each case is one wardrobe x one mood x one weather reading, plus a few cases that
 * check the wear-history priorities ("Wear more" and repeatedly skipped pieces).
 *
 * Bump EVAL_SET_VERSION whenever a case changes, so reports from different sets are never compared.
 */
import { STARTER_CATALOG, buildCatalogItem } from '../../data/starterCatalog';
import { MOODS } from '../../data/moods';
import type { ClothingItem, FashionMood, WeatherData } from '../../types';
import type { BehavioralContext } from '../../services/agents/StylistAgent';

export const EVAL_SET_VERSION = 'stylist-v2';

export interface EvalWardrobe {
    id: string;
    /** Who this closet stands in for. */
    label: string;
    items: ClothingItem[];
}

export interface EvalWeather {
    id: string;
    label: string;
    /** null = no reading (no location, or outside NWS coverage). */
    data: WeatherData | null;
}

export interface StylistEvalCase {
    id: string;
    wardrobe: EvalWardrobe;
    mood: FashionMood;
    weather: EvalWeather;
    behavioral?: BehavioralContext;
    /** What the case is checking, in a few words (shown in the report). */
    focus: string;
}

/** "slug:Color" pairs, e.g. "tops-button-down:White". */
function wardrobe(id: string, label: string, pieces: string[]): EvalWardrobe {
    const items = pieces.map((piece) => {
        const [slug, color] = piece.split(':');
        const entry = STARTER_CATALOG.find((e) => e.slug === slug);
        if (!entry) throw new Error(`Eval set: unknown catalog slug "${slug}"`);
        if (!entry.colors.includes(color)) throw new Error(`Eval set: ${slug} has no color "${color}"`);
        return {
            ...buildCatalogItem(entry, color),
            id: `${id}-${slug.replace(/^[a-z]+-/, '')}-${color.toLowerCase()}`,
            dateAdded: new Date('2026-01-01T00:00:00Z'),
        };
    });
    return { id, label, items };
}

export const EVAL_WARDROBES: EvalWardrobe[] = [
    wardrobe('office', 'Office minimalist: neutral, work-leaning, 15 pieces', [
        'tops-button-down:White', 'tops-button-down:Blue', 'tops-silk-blouse:Cream', 'tops-crew-tee:White', 'tops-knit-sweater:Navy',
        'bottoms-trousers:Black', 'bottoms-trousers:Grey', 'bottoms-chinos:Beige',
        'outerwear-blazer:Navy', 'outerwear-wool-coat:Beige', 'outerwear-trench-coat:Beige',
        'dresses-wrap-dress:Black',
        'shoes-loafers:Brown', 'shoes-ankle-boots:Black', 'shoes-sneakers:White',
    ]),
    wardrobe('weekend', 'Weekend casual: denim, knits and athleisure, 17 pieces', [
        'tops-hoodie:Grey', 'tops-crew-tee:Black', 'tops-crew-tee:Olive', 'tops-crew-tee:White', 'tops-knit-sweater:Cream',
        'bottoms-slim-jeans:Blue', 'bottoms-slim-jeans:Black', 'bottoms-denim-shorts:Blue', 'bottoms-chinos:Olive',
        'outerwear-denim-jacket:Blue', 'outerwear-puffer-parka:Black', 'outerwear-cardigan:Grey', 'outerwear-rain-jacket:Yellow',
        'dresses-sundress:White',
        'shoes-sneakers:White', 'shoes-sneakers:Navy', 'shoes-ankle-boots:Brown',
    ]),
    wardrobe('dressy', 'Dress-heavy and colorful: skirts, dresses, a few tailored pieces, 18 pieces', [
        'tops-silk-blouse:Pink', 'tops-silk-blouse:Black', 'tops-button-down:Cream',
        'bottoms-pleated-skirt:Black', 'bottoms-pleated-skirt:Pink', 'bottoms-trousers:Beige', 'bottoms-slim-jeans:White',
        'dresses-wrap-dress:Navy', 'dresses-wrap-dress:Pink', 'dresses-wrap-dress:Olive', 'dresses-sundress:Pink', 'dresses-sundress:Cream',
        'outerwear-blazer:Black', 'outerwear-cardigan:Beige', 'outerwear-trench-coat:Black', 'outerwear-wool-coat:Black',
        'shoes-loafers:Black', 'shoes-ankle-boots:Beige',
    ]),
    wardrobe('starter', 'Brand-new user: 5 starter picks, no outer layer, no boots', [
        'tops-crew-tee:White', 'tops-button-down:Blue',
        'bottoms-slim-jeans:Blue', 'bottoms-chinos:Beige',
        'shoes-sneakers:White',
    ]),
];

const reading = (temperature: number, condition: string, extra: Partial<WeatherData> = {}): WeatherData => ({
    temperature,
    feelsLike: temperature,
    condition,
    humidity: 60,
    windSpeed: 8,
    location: 'Eval City',
    ...extra,
});

export const EVAL_WEATHERS: EvalWeather[] = [
    { id: 'cold', label: 'Cold and clear, 2 °C', data: reading(2, 'Clear', { feelsLike: -1 }) },
    { id: 'cool-rain', label: 'Cool rain, 11 °C', data: reading(11, 'Rain', { humidity: 90 }) },
    { id: 'mild', label: 'Mild and sunny, 19 °C', data: reading(19, 'Sunny') },
    { id: 'hot', label: 'Hot and sunny, 30 °C', data: reading(30, 'Sunny', { feelsLike: 32 }) },
    { id: 'snow', label: 'Snow, -3 °C', data: reading(-3, 'Snow', { feelsLike: -7 }) },
    { id: 'windy', label: 'Windy and cool, 12 °C', data: reading(12, 'Partly Cloudy', { windSpeed: 45 }) },
    { id: 'warm-rain', label: 'Warm rain, 26 °C', data: reading(26, 'Rain Showers', { humidity: 85 }) },
    { id: 'unknown', label: 'No weather reading', data: null },
];

const moodById = (id: string) => {
    const mood = MOODS.find((m) => m.id === id);
    if (!mood) throw new Error(`Eval set: unknown mood "${id}"`);
    return mood;
};
const weatherById = (id: string) => EVAL_WEATHERS.find((w) => w.id === id)!;
const wardrobeById = (id: string) => EVAL_WARDROBES.find((w) => w.id === id)!;

function buildCases(): StylistEvalCase[] {
    const cases: StylistEvalCase[] = [];
    // Core grid: every closet, every mood, every weather.
    for (const w of EVAL_WARDROBES) {
        for (const mood of MOODS) {
            for (const weather of EVAL_WEATHERS) {
                cases.push({
                    id: `${w.id}/${mood.id}/${weather.id}`,
                    wardrobe: w,
                    mood,
                    weather,
                    focus: 'mood, weather and composition',
                });
            }
        }
    }
    // Wear-history priorities. Each "Wear more" piece suits the mood, so the Stylist should use it.
    const priority = (wardrobeId: string, moodId: string, weatherId: string, focus: string, behavioral: BehavioralContext): StylistEvalCase => ({
        id: `${wardrobeId}/${moodId}/${weatherId}/${focus.replace(/\s+/g, '-')}`,
        wardrobe: wardrobeById(wardrobeId),
        mood: moodById(moodId),
        weather: weatherById(weatherId),
        behavioral,
        focus,
    });
    cases.push(
        priority('office', 'professional', 'mild', 'wear more', { tryItItemIds: ['office-silk-blouse-cream'], leastWornItemIds: [] }),
        priority('weekend', 'casual', 'mild', 'wear more', { tryItItemIds: ['weekend-chinos-olive'], leastWornItemIds: [] }),
        priority('dressy', 'occasion', 'mild', 'wear more', { tryItItemIds: ['dressy-wrap-dress-olive'], leastWornItemIds: [] }),
        priority('weekend', 'casual', 'cold', 'least worn', { tryItItemIds: [], leastWornItemIds: ['weekend-knit-sweater-cream'] }),
        priority('office', 'professional', 'cool-rain', 'skipped pieces', { tryItItemIds: [], leastWornItemIds: [], deprioritizeItemIds: ['office-trousers-black', 'office-button-down-white'] }),
        priority('weekend', 'casual', 'mild', 'skipped pieces', { tryItItemIds: [], leastWornItemIds: [], deprioritizeItemIds: ['weekend-slim-jeans-blue', 'weekend-crew-tee-white'] }),
    );
    return cases;
}

export const STYLIST_EVAL_CASES: StylistEvalCase[] = buildCases();
