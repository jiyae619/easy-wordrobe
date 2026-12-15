import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EVAL_WARDROBES, STYLIST_EVAL_CASES } from '../cases';
import { gradeBatch, gradeCopy, gradeLook, isValidShape, summarize } from '../graders';
import { agreement, lookKey, parseJudge, type JudgeScore } from '../judge';
import { renderReport, renderReviewHtml } from '../report';
import { buildCodeLooks } from '../../../services/agents/StylistAgent';
import type { ClothingItem, OutfitSuggestion } from '../../../types';

const caseById = (id: string) => STYLIST_EVAL_CASES.find((c) => c.id === id)!;
const piece = (wardrobeId: string, id: string): ClothingItem =>
    EVAL_WARDROBES.find((w) => w.id === wardrobeId)!.items.find((i) => i.id === id)!;
const look = (items: ClothingItem[], explanation = ''): OutfitSuggestion => ({
    id: 'x', items, mood: caseById('office/professional/mild').mood, weatherMatch: 50, wearScore: 50, moodMatch: 80, explanation,
});

describe('stylist eval set', () => {
    it('has stable, unique case ids and only real catalog photos', () => {
        const ids = STYLIST_EVAL_CASES.map((c) => c.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids.length).toBe(4 * 3 * 8 + 6);
        for (const w of EVAL_WARDROBES) {
            for (const item of w.items) {
                expect(existsSync(join(process.cwd(), 'public', item.imageUrl)), item.imageUrl).toBe(true);
            }
        }
    });

    it('points every priority case at pieces in its closet', () => {
        for (const c of STYLIST_EVAL_CASES.filter((x) => x.behavioral)) {
            const ids = new Set(c.wardrobe.items.map((i) => i.id));
            const b = c.behavioral!;
            for (const id of [...b.tryItItemIds, ...b.leastWornItemIds, ...(b.deprioritizeItemIds ?? [])]) {
                expect(ids.has(id), `${c.id}: ${id}`).toBe(true);
            }
        }
    });
});

describe('stylist graders', () => {
    it('checks the outfit shape', () => {
        const top = piece('office', 'office-button-down-white');
        const bottom = piece('office', 'office-trousers-black');
        const dress = piece('office', 'office-wrap-dress-black');
        const shoes = piece('office', 'office-loafers-brown');
        const boots = piece('office', 'office-ankle-boots-black');
        expect(isValidShape([top, bottom, shoes])).toBe(true);
        expect(isValidShape([dress, shoes])).toBe(true);
        expect(isValidShape([dress, bottom])).toBe(false);
        expect(isValidShape([top, bottom, shoes, boots])).toBe(false);
        expect(isValidShape([top, shoes])).toBe(false);
    });

    it('grades explanation copy', () => {
        const items = [piece('office', 'office-button-down-white')];
        expect(gradeCopy('Crisp white shirt, ready for the meeting.', items).ok).toBe(true);
        expect(gradeCopy('A crisp shirt.', items).namesColor).toBe(false);
        expect(gradeCopy('White shirt - sharp.', items).hasDash).toBe(true);
        expect(gradeCopy('White. Shirt. Now.', items).sentences).toBe(3);
    });

    it('flags a coat with no top under it', () => {
        const c = caseById('office/professional/mild');
        const g = gradeLook(look([piece('office', 'office-blazer-navy'), piece('office', 'office-trousers-black')]), c);
        expect(g.noTopUnderOuter).toBe(true);
        expect(g.pass).toBe(false);
    });

    it('fails a missing raincoat in the rain but not what the closet cannot supply', () => {
        const rain = caseById('office/professional/cool-rain');
        const g = gradeLook(look([piece('office', 'office-button-down-white'), piece('office', 'office-trousers-black'), piece('office', 'office-loafers-brown')]), rain);
        expect(g.weatherMissing).toEqual(['weatherproof layer', 'boots']);
        expect(g.pass).toBe(false);

        // The starter closet owns no outer layer and no boots: nothing is "missing" in the rain.
        const starter = caseById('starter/casual/cool-rain');
        const s = gradeLook(look([piece('starter', 'starter-crew-tee-white'), piece('starter', 'starter-slim-jeans-blue')]), starter);
        expect(s.weatherMissing).toEqual([]);
    });

    it('counts off-mood pieces as a closet gap when the closet has nothing better', () => {
        const c = caseById('weekend/professional/mild');
        const g = gradeLook(look([piece('weekend', 'weekend-hoodie-grey'), piece('weekend', 'weekend-slim-jeans-blue')]), c);
        expect(g.offMoodPieces).toBeGreaterThan(0);
        expect(g.closetGap).toContain('too few on-mood pieces');
        expect(g.failures.some((f) => f.includes('off-mood'))).toBe(false);
    });

    it('scores the rules baseline on every case', () => {
        const batches = STYLIST_EVAL_CASES.map((c) => gradeBatch(buildCodeLooks(c.wardrobe.items, c.mood, c.weather.data, c.behavioral), c, 'rules', { latencyMs: 0 }));
        const s = summarize(batches, { gradeCopyText: false });
        expect(s.cases).toBe(STYLIST_EVAL_CASES.length);
        // A thin closet can give fewer than 3 looks, but never the same outfit twice.
        expect(s.fullBatchRate).toBeGreaterThan(0.95);
        expect(batches.every((b) => b.lookCount > 0 && b.distinctLooks === b.lookCount)).toBe(true);
        expect(s.noTopRate).toBe(0);
        expect(s.stackedCoatRate).toBe(0);
        expect(s.weatherBreakRate).toBe(0);
        expect(s.weatherBreakRate).toBe(0);
        expect(s.priorityHonoredRate).toBe(1);
        expect(s.copyOkRate).toBeNull();

        const run = { meta: { Model: 'test' }, runs: [{ source: 'rules' as const, batches }] };
        expect(renderReport(run)).toContain('## Scorecard');
        const html = renderReviewHtml(run, '../public');
        expect(html).toContain('../public/catalog-images/');
        expect(html).not.toContain('"source":"rules","lookIndex":0,"context":"<');
    });
});

describe('stylist judge', () => {
    it('parses scores and rejects incomplete ones', () => {
        const parsed = parseJudge([
            { mood: 4, color: 7, weather: 3, wouldWear: 2, verdict: 'down', note: 'too plain' },
            { mood: 4, color: 4, weather: 4, verdict: 'up' },
        ], 3);
        expect(parsed[0]).toEqual({ mood: 4, color: 5, weather: 3, wouldWear: 2, verdict: 'down', note: 'too plain' });
        expect(parsed[1]).toBeNull();
        expect(parsed[2]).toBeNull();
    });

    it('measures agreement with people', () => {
        const j = (verdict: 'up' | 'down'): JudgeScore => ({ mood: 3, color: 3, weather: 3, wouldWear: 3, verdict, note: '' });
        const judge = new Map([
            [lookKey('a', 'ai', 0), j('up')],
            [lookKey('a', 'ai', 1), j('down')],
            [lookKey('a', 'ai', 2), j('down')],
            [lookKey('b', 'ai', 0), j('up')],
        ]);
        const human = [
            { caseId: 'a', source: 'ai', lookIndex: 0, verdict: 'up' as const },
            { caseId: 'a', source: 'ai', lookIndex: 1, verdict: 'down' as const },
            { caseId: 'a', source: 'ai', lookIndex: 2, verdict: 'up' as const },
            { caseId: 'b', source: 'ai', lookIndex: 0, verdict: 'up' as const },
            { caseId: 'c', source: 'ai', lookIndex: 0, verdict: 'down' as const },
        ];
        const a = agreement(human, judge)!;
        expect(a.compared).toBe(4);
        expect(a.agreement).toBe(0.75);
        expect(a.judgeTooStrict).toBe(1);
        expect(a.judgeTooLenient).toBe(0);
        expect(a.kappa).toBeCloseTo(0.5, 5);
        expect(agreement([], judge)).toBeNull();
    });
});
