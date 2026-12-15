/**
 * Look feedback report: what real users do with the Stylist's looks (thumbs, reasons, swaps, wears).
 *
 *   npm run feedback:report                         read every user's lookEvents from Firestore
 *   FEEDBACK_EVENTS=events.json npm run feedback:report   use an exported file instead
 *   FEEDBACK_SINCE=2026-12-01                       only events on or after this date
 *
 * Firestore access uses the Admin SDK from functions/ (run `npm --prefix functions install` once)
 * with Application Default Credentials: `gcloud auth application-default login`, or
 * GOOGLE_APPLICATION_CREDENTIALS pointing at a service account key. Set FIREBASE_PROJECT_ID (or
 * VITE_FIREBASE_PROJECT_ID in .env.production / .env).
 *
 * Writes scripts/feedback/out/ (gitignored): the markdown report, every event as JSON, and the looks
 * people turned down (with their pieces) as seeds for new Stylist eval cases.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, it } from 'vitest';
import { summarizeLookEvents, type LookEvent, type LookFunnel } from '../../src/services/feedback/lookFeedback';

type Event = LookEvent & { uid: string };
type Piece = { name: string; category: string };

for (const file of ['.env.production', '.env.local', '.env']) {
    try { process.loadEnvFile(path.resolve(file)); } catch { /* optional */ }
}

async function loadFromFirestore(): Promise<{ events: Event[]; pieces: Map<string, Piece> }> {
    const projectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID;
    if (!projectId || projectId === 'report') throw new Error('Set FIREBASE_PROJECT_ID (or VITE_FIREBASE_PROJECT_ID) to read Firestore, or FEEDBACK_EVENTS to read a file.');
    let req: NodeRequire;
    try {
        req = createRequire(path.resolve('functions/package.json'));
        req.resolve('firebase-admin/app');
    } catch {
        throw new Error('firebase-admin not found: run `npm --prefix functions install` once.');
    }
    const { initializeApp, applicationDefault } = req('firebase-admin/app');
    const { getFirestore } = req('firebase-admin/firestore');
    const app = initializeApp({ credential: applicationDefault(), projectId }, 'feedback-report');
    const db = getFirestore(app);

    // Filtered in memory: a date filter on a collection group query would need an extra index.
    const snap = await db.collectionGroup('lookEvents').get();
    const events: Event[] = snap.docs.map((d: { ref: { path: string }; data: () => Record<string, unknown> }) => {
        const data = d.data();
        return { ...data, uid: d.ref.path.split('/')[1], date: new Date(String(data.date)) } as Event;
    });

    // Piece names for the looks people turned down, read only for users who gave a 👎.
    const pieces = new Map<string, Piece>();
    const uids = [...new Set(events.filter((e) => e.action === 'thumbs_down').map((e) => e.uid))];
    for (const uid of uids) {
        const items = await db.collection('users').doc(uid).collection('wardrobe').get();
        for (const doc of items.docs) {
            const c = doc.data();
            pieces.set(`${uid}|${doc.id}`, { name: [c.color, c.subcategory].filter(Boolean).join(' '), category: String(c.category ?? '') });
        }
    }
    return { events, pieces };
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
/** A share of nothing is unknown, not 0%. */
const share = (x: number, of: number) => (of === 0 ? '—' : pct(x));

function funnelRows(f: LookFunnel): string[][] {
    return [
        ['Looks shown', String(f.looksShown)],
        ['Got a 👍 or 👎', pct(f.thumbsRate)],
        ['👍 share of thumbs', `${share(f.upShare, f.thumbsUp + f.thumbsDown)} (${f.thumbsUp} up, ${f.thumbsDown} down)`],
        ['**Worn (any form)**', `**${pct(f.acceptRate)}**`],
        ['Worn exactly as suggested', String(f.woreAsIs)],
        ['Worn after swapping pieces', `${f.woreAfterChanges} (avg ${f.avgPiecesChanged.toFixed(1)} pieces changed)`],
        ['Share of wears with a swap', share(f.changedShare, f.woreAsIs + f.woreAfterChanges)],
        ['Opened in Tweak', String(f.tweakOpened)],
        ['Skipped', String(f.skipped)],
        ['👍 but skipped (liked, not today)', String(f.likedButSkipped)],
        ['👎 but worn anyway', String(f.dislikedButWorn)],
        ['"Show me more"', String(f.regenerated)],
        ['Own mixes worn (built in Tweak)', String(f.ownMixesWorn)],
    ];
}

const table = (header: string[], rows: string[][]) =>
    [`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

function breakdown(title: string, events: Event[], keyOf: (e: Event) => string): string {
    const keys = [...new Set(events.filter((e) => e.source !== 'own').map(keyOf))].sort();
    const rows = keys.map((k) => {
        const looks = new Set(events.filter((e) => keyOf(e) === k).map((e) => `${e.uid}|${e.lookId}`));
        const f = summarizeLookEvents(events.filter((e) => looks.has(`${e.uid}|${e.lookId}`)));
        return [k, String(f.looksShown), share(f.upShare, f.thumbsUp + f.thumbsDown), share(f.acceptRate, f.looksShown), share(f.changedShare, f.woreAsIs + f.woreAfterChanges), String(f.skipped)];
    });
    return `## ${title}\n\n${table([title.replace('By ', ''), 'Shown', '👍 share', 'Worn', 'Worn with swaps', 'Skipped'], rows)}\n`;
}

describe('look feedback report', () => {
    it('writes the report', async () => {
        const fromFile = process.env.FEEDBACK_EVENTS;
        const loaded = fromFile
            ? { events: (JSON.parse(await fs.readFile(path.resolve(fromFile), 'utf8')) as Event[]).map((e) => ({ ...e, date: new Date(e.date) })), pieces: new Map<string, Piece>() }
            : await loadFromFirestore();

        const since = process.env.FEEDBACK_SINCE ? new Date(process.env.FEEDBACK_SINCE) : null;
        const events = since ? loaded.events.filter((e) => e.date >= since) : loaded.events;
        const pieces = loaded.pieces;
        const f = summarizeLookEvents(events);
        const out: string[] = [
            '# Look feedback',
            '',
            `- Events: ${events.length} from ${f.users} users${process.env.FEEDBACK_SINCE ? ` since ${process.env.FEEDBACK_SINCE}` : ''}`,
            `- Generated: ${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}`,
            '',
            '## Funnel per suggested look',
            '',
            table(['Step', 'Value'], funnelRows(f)),
            '',
            breakdown('By source', events, (e) => (e.source === 'rules' ? 'rules (AI unavailable)' : e.source)),
            breakdown('By mood', events, (e) => e.mood),
            breakdown('By stack position', events, (e) => (e.position === null ? '—' : `look ${e.position + 1}`)),
            breakdown('By weather', events, (e) => e.weather),
            '## Why people said 👎',
            '',
            table(['Reason', 'Count'], Object.entries(f.reasons).sort((a, b) => b[1] - a[1]).map(([r, n]) => [r, String(n)])),
            '',
            '## Which pieces people swap',
            '',
            table(['Slot', 'Swaps'], Object.entries(f.swapsBySlot).sort((a, b) => b[1] - a[1]).map(([s, n]) => [s, String(n)])),
            '',
        ];

        // Looks turned down: last thumb is 👎. Seeds for new eval cases (the closet and context are what matter).
        const lastThumb = new Map<string, Event>();
        for (const e of [...events].sort((a, b) => a.date.getTime() - b.date.getTime())) {
            if (e.action === 'thumbs_down' || e.action === 'thumbs_up' || e.action === 'thumb_cleared') lastThumb.set(`${e.uid}|${e.lookId}`, e);
        }
        const reasonsFor = (key: string) => events.filter((e) => e.action === 'reason' && `${e.uid}|${e.lookId}` === key).flatMap((e) => e.reasons ?? []);
        const downs = [...lastThumb.entries()].filter(([, e]) => e.action === 'thumbs_down').map(([key, e]) => ({
            mood: e.mood,
            weather: e.weather,
            source: e.source,
            position: e.position,
            reasons: reasonsFor(key),
            pieces: e.suggestedItemIds.map((id) => pieces.get(`${e.uid}|${id}`) ?? { name: id, category: '' }),
        }));
        out.push('## Looks turned down', '', `${downs.length} looks. All of them are in \`out/thumbs-down.json\`; turn the telling ones into Stylist eval cases (\`src/eval/stylist/cases.ts\`).`, '');
        if (downs.length > 0) {
            out.push(table(['Mood', 'Weather', 'Source', 'Pieces', 'Why'], downs.slice(0, 25).map((d) => [d.mood, d.weather, d.source, d.pieces.map((p) => p.name).join(', '), d.reasons.join(', ') || '—'])), '');
        }

        const dir = path.resolve('scripts/feedback/out');
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(path.join(dir, 'look-feedback-report.md'), out.join('\n'));
        await fs.writeFile(path.join(dir, 'thumbs-down.json'), JSON.stringify(downs, null, 2));
        if (!fromFile) await fs.writeFile(path.join(dir, 'events.json'), JSON.stringify(events, null, 2));
        process.stdout.write(`[feedback] ${events.length} events from ${f.users} users → scripts/feedback/out/look-feedback-report.md\n`);
    });
});
