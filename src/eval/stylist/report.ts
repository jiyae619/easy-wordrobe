/**
 * Stylist eval output: a markdown scorecard (AI vs the rules-only baseline) and a blind review page
 * for people to rate looks with thumbs up/down. Both are pure string builders; the runner writes them.
 */
import type { ClothingItem } from '../../types';
import { itemName } from '../../utils/itemName';
import { STYLIST_EVAL_CASES, type StylistEvalCase } from './cases';
import { summarize, type BatchGrade, type EvalSummary, type LookSource } from './graders';
import { agreement, lookKey, type HumanRating, type JudgeScore } from './judge';
import { humanMajority, pairAgreement, type HumanPairRating, type Pair, type PairSummary, type PairVerdict } from './pairwise';

export interface SourceRun {
    source: LookSource;
    batches: BatchGrade[];
    /** lookKey -> judge score, when the judge ran. */
    judge?: Record<string, JudgeScore>;
}

export interface PairwiseRun {
    cheapModel: string;
    strongModel: string;
    /** Every AI-vs-rules pair, with how it was decided. */
    pairs: Array<Pair & PairVerdict>;
    summary: PairSummary;
    usage: { calls: number; inputTokens: number; outputTokens: number; estimatedUsd: number | null };
}

export interface EvalRun {
    meta: Record<string, string>;
    runs: SourceRun[];
    pairwise?: PairwiseRun;
}

function renderPairwise(pw: PairwiseRun, humanPairs: HumanPairRating[]): string[] {
    const s = pw.summary;
    const out = ['## Head to head: AI vs rules', '',
        `Each AI look against the rules look at the same stack position, judged blind in both orders (cheap judge \`${pw.cheapModel}\`, unsure pairs to \`${pw.strongModel}\`). Code settles pairs first: same look = tie, one look fails a code check = the other wins.`, ''];
    out.push(table(['Result', 'Pairs', 'Share'], [
        ['AI better', String(s.aiWins), pct(s.decided ? s.aiWins / s.decided : null)],
        ['Rules better', String(s.rulesWins), pct(s.decided ? s.rulesWins / s.decided : null)],
        ['Tie', String(s.ties), pct(s.decided ? s.ties / s.decided : null)],
        ['**AI score** (tie = half)', '', pct(s.aiScore)],
    ]));
    out.push('');
    out.push(table(['Decided by', 'Pairs'], (Object.entries(s.byDecider) as Array<[string, number]>).filter(([, n]) => n > 0).map(([k, n]) => [k, String(n)])));
    out.push('');
    out.push(`- Order flips (cheap judge changed its pick when the order changed): ${s.orderFlips}. Escalated to the strong judge: ${s.escalated}.`);
    const reasons = Object.entries(s.reasons).sort((a, b) => b[1] - a[1]).map(([r, n]) => `${r} (${n})`).join(', ');
    out.push(`- Why the loser lost (model-judged pairs): ${reasons || '—'}.`);
    out.push(`- Judge calls: ${pw.usage.calls}, ${pw.usage.inputTokens.toLocaleString('en-US')} input / ${pw.usage.outputTokens.toLocaleString('en-US')} output tokens${pw.usage.estimatedUsd !== null ? `, about $${pw.usage.estimatedUsd.toFixed(2)}` : ''}.`);
    if (humanPairs.length > 0) {
        const judged = new Map(pw.pairs.filter((p) => p.decidedBy !== 'code' && p.decidedBy !== 'not judged').map((p) => [p.key, p.winner]));
        const a = pairAgreement(humanMajority(humanPairs), judged);
        out.push(a
            ? `- Judge vs people: agree on ${pct(a.agreement)} of ${a.compared} pairs, kappa ${a.kappa.toFixed(2)} (0.6+ is usable).`
            : '- Judge vs people: no pair rated by both yet.');
    }
    out.push('');
    return out;
}

const pct = (x: number | null) => (x === null ? '—' : `${(x * 100).toFixed(1)}%`);
const num = (x: number | null, digits = 1) => (x === null ? '—' : x.toFixed(digits));
const LABEL: Record<LookSource, string> = { ai: 'AI stylist', rules: 'Rules only (baseline)' };

const SCORECARD: Array<[string, (s: EvalSummary) => string, string]> = [
    ['**Look pass rate**', (s) => pct(s.lookPassRate), 'All code checks pass (headline)'],
    ['Batch pass rate', (s) => pct(s.batchPassRate), 'All 3 looks in the batch pass'],
    ['3 looks returned', (s) => pct(s.fullBatchRate), ''],
    ['Fell back to rules', (s) => pct(s.fallbackRate), 'AI call failed or gave no valid look'],
    ['Avg mood match (0–100)', (s) => num(s.avgMoodMatch), 'Same score as the card on Today'],
    ['Anchored on a textbook piece', (s) => pct(s.anchorRate), ''],
    ['Outer layer with no top under it', (s) => pct(s.noTopRate), 'Lower is better'],
    ['Two coats at once', (s) => pct(s.stackedCoatRate), 'Lower is better'],
    ['Looks held back by the closet', (s) => pct(s.closetGapRate), 'Not counted as failures'],
    ['Avg weather match (0–100)', (s) => num(s.avgWeatherMatch), ''],
    ['Looks with a piece wrong for the weather', (s) => pct(s.weatherBreakRate), 'Lower is better'],
    ['Looks missing a needed layer / boots', (s) => pct(s.weatherMissingRate), 'Lower is better'],
    ['Looks the code fixed for weather', (s) => pct(s.weatherPatchedRate), 'Model missed a weather rule (AI only)'],
    ['Looks the code gave a top', (s) => pct(s.topAddedRate), 'Model put a layer over no top (AI only)'],
    ['Distinct looks per batch (of 3)', (s) => num(s.avgDistinct, 2), ''],
    ['Piece overlap between looks', (s) => pct(s.avgOverlap), 'Lower = more variety'],
    ['"Wear more" piece used', (s) => pct(s.priorityHonoredRate), 'Cases with a priority piece'],
    ['Skipped pieces kept to ≤1', (s) => pct(s.skippedRespectedRate), 'Cases with skipped pieces'],
    ['Copy follows the rules', (s) => pct(s.copyOkRate), '≤20 words, ≤2 sentences, no dash, names a color'],
    ['Avg latency (ms)', (s) => num(s.avgLatencyMs, 0), ''],
];

function table(header: string[], rows: string[][]): string {
    return [`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
}

function groupBy<T>(xs: T[], key: (x: T) => string): Map<string, T[]> {
    const m = new Map<string, T[]>();
    for (const x of xs) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
    return m;
}

const caseById = new Map(STYLIST_EVAL_CASES.map((c) => [c.id, c]));
const itemsOf = (c: StylistEvalCase, ids: string[]): ClothingItem[] =>
    ids.map((id) => c.wardrobe.items.find((i) => i.id === id)).filter((i): i is ClothingItem => Boolean(i));

export function renderReport(run: EvalRun, human: HumanRating[] = [], humanPairs: HumanPairRating[] = []): string {
    const out: string[] = ['# Stylist eval', ''];
    for (const [k, v] of Object.entries(run.meta)) out.push(`- ${k}: ${v}`);
    out.push('');

    const summaries = run.runs.map((r) => ({ r, s: summarize(r.batches, { gradeCopyText: r.source === 'ai' }) }));
    out.push('## Scorecard', '');
    out.push(table(['Metric', ...summaries.map(({ r }) => LABEL[r.source]), 'Notes'],
        SCORECARD.map(([name, f, note]) => [name, ...summaries.map(({ s }) => f(s)), note])));
    out.push('', `Cases: ${summaries[0]?.s.cases ?? 0} · looks per source: ${summaries.map(({ r, s }) => `${r.source} ${s.looks}`).join(', ')}`, '');
    const ai = summaries.find(({ r }) => r.source === 'ai');
    if (ai && ai.s.fallbackRate > 0) {
        out.push(`> **Warning:** the AI stylist fell back to rules on ${pct(ai.s.fallbackRate)} of cases, so those AI numbers are really rules looks.${ai.s.fallbackRate === 1 ? ' Check GEMINI_API_KEY and the model name.' : ''}`, '');
    }

    for (const [title, keyOf] of [
        ['By mood', (c: StylistEvalCase) => c.mood.name],
        ['By weather', (c: StylistEvalCase) => c.weather.label],
        ['By closet', (c: StylistEvalCase) => c.wardrobe.label],
    ] as const) {
        out.push(`## ${title}`, '', 'Look pass rate (avg mood match).', '');
        const groups = new Set(STYLIST_EVAL_CASES.map(keyOf));
        out.push(table([title.replace('By ', ''), ...run.runs.map((r) => LABEL[r.source])], [...groups].map((g) => [
            g,
            ...run.runs.map((r) => {
                const s = summarize(r.batches.filter((b) => {
                    const c = caseById.get(b.caseId);
                    return c ? keyOf(c) === g : false;
                }));
                return `${pct(s.lookPassRate)} (${num(s.avgMoodMatch, 0)})`;
            }),
        ])));
        out.push('');
    }

    const judged = run.runs.filter((r) => r.judge && Object.keys(r.judge).length > 0);
    if (judged.length > 0) {
        out.push('## LLM judge', '', 'Average 1–5 scores and the share of looks the judge would show a client as is.', '');
        out.push(table(['Source', 'Looks judged', 'Mood', 'Color', 'Weather', 'Would wear', 'Thumbs up'], judged.map((r) => {
            const scores = Object.values(r.judge!);
            const avg = (f: (j: JudgeScore) => number) => num(scores.reduce((s, j) => s + f(j), 0) / Math.max(1, scores.length), 2);
            return [LABEL[r.source], String(scores.length), avg((j) => j.mood), avg((j) => j.color), avg((j) => j.weather), avg((j) => j.wouldWear),
                pct(scores.filter((j) => j.verdict === 'up').length / Math.max(1, scores.length))];
        })));
        out.push('');
    }

    if (run.pairwise) out.push(...renderPairwise(run.pairwise, humanPairs));

    if (human.length > 0) {
        out.push('## Human ratings', '');
        out.push(table(['Source', 'Looks rated', 'Thumbs up', 'Top reasons for 👎'], [...groupBy(human, (h) => h.source)].map(([source, hs]) => {
            const reasons = [...groupBy(hs.flatMap((h) => h.reasons ?? []), (x) => x)].sort((a, b) => b[1].length - a[1].length).slice(0, 3);
            return [LABEL[source as LookSource] ?? source, String(hs.length), pct(hs.filter((h) => h.verdict === 'up').length / hs.length),
                reasons.map(([r, n]) => `${r} (${n})`).join(', ') || '—'];
        })));
        const judgeAll = new Map(judged.flatMap((r) => Object.entries(r.judge!)));
        const a = agreement(human, judgeAll);
        out.push('');
        out.push(a
            ? `Judge vs people: agree on ${pct(a.agreement)} of ${a.compared} looks, kappa ${a.kappa.toFixed(2)} (0.6+ is usable). Judge stricter than people on ${a.judgeTooStrict}, more lenient on ${a.judgeTooLenient}.`
            : 'Judge vs people: no looks rated by both yet. Run with EVAL_JUDGE=1 on the same results to compare.');
        out.push('');
    }

    out.push('## Failing looks', '', 'Up to 20 per source, so regressions are easy to inspect.', '');
    for (const r of run.runs) {
        const fails = r.batches.flatMap((b) => b.looks.map((l, i) => ({ b, l, i }))).filter(({ l }) => !l.pass);
        out.push(`### ${LABEL[r.source]} (${fails.length} failing)`, '');
        if (fails.length === 0) { out.push('None.', ''); continue; }
        out.push(table(['Case', 'Look', 'Pieces', 'Why'], fails.slice(0, 20).map(({ b, l, i }) => {
            const c = caseById.get(b.caseId);
            return [b.caseId, String(i + 1), c ? itemsOf(c, l.itemIds).map(itemName).join(', ') : l.itemIds.join(', '), l.failures.join('; ')];
        })));
        out.push('');
    }

    out.push('## How to read this', '',
        '- **Code checks** use the same mood and weather rules as the app (`moodFit.ts`, `weatherFit.ts`, `docs/STYLE_RULES.md`). They catch rule breaks, not taste.',
        '- **Rules only** is what users see when the AI is down. If the AI does not beat it on taste (judge and human thumbs) while matching it on the code checks, the model call is not earning its latency and cost.',
        '- **Taste** comes from the LLM judge (`EVAL_JUDGE=1`) and from people rating looks blind on `scripts/eval/stylist/out/review.html`. Trust the judge only once its kappa against people is 0.6 or higher.',
        '');
    return out.join('\n');
}

// ------------------------------------------------------------------
// Blind review page
// ------------------------------------------------------------------

export const REVIEW_REASONS = ['Not my style', 'Wrong for the weather', 'Wrong for the mood', 'Colors clash', "Don't like a piece"];

interface ReviewCard {
    key: string;
    caseId: string;
    source: string;
    lookIndex: number;
    context: string;
    explanation: string;
    pieces: Array<{ name: string; image: string }>;
}

/** Deterministic shuffle so the page order is stable between runs but sources are mixed. */
function shuffle<T>(xs: T[], seed = 7): T[] {
    const a = [...xs];
    let s = seed;
    for (let i = a.length - 1; i > 0; i -= 1) {
        s = (s * 1103515245 + 12345) & 0x7fffffff;
        const j = s % (i + 1);
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

/**
 * One card per look, sources mixed and unlabeled (blind), each with 👍 / 👎 and reason chips.
 * Ratings stay in the browser (localStorage) until "Download ratings" saves them as JSON for
 * EVAL_HUMAN. `imageBase` is prefixed to the catalog image paths (/catalog-images/...).
 */
export function renderReviewHtml(run: EvalRun, imageBase: string): string {
    const cards: ReviewCard[] = [];
    for (const r of run.runs) {
        for (const b of r.batches) {
            const c = caseById.get(b.caseId);
            if (!c) continue;
            b.looks.forEach((l, i) => cards.push({
                key: lookKey(b.caseId, r.source, i),
                caseId: b.caseId,
                source: r.source,
                lookIndex: i,
                context: `${c.mood.name} · ${c.weather.label}`,
                explanation: r.source === 'ai' ? l.explanation : '',
                pieces: itemsOf(c, l.itemIds).map((item) => ({ name: itemName(item), image: imageBase + item.imageUrl })),
            }));
        }
    }
    const data = JSON.stringify(shuffle(cards)).replace(/</g, '\\u003c');
    const reasons = JSON.stringify(REVIEW_REASONS);
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Stylist eval: rate looks</title>
<style>
body{font:15px/1.4 system-ui,sans-serif;margin:0;background:#f4f5f0;color:#1d231b}
header{position:sticky;top:0;background:#1d231b;color:#f4f5f0;padding:12px 16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;z-index:1}
header button{font:inherit;border:0;border-radius:99px;padding:6px 14px;background:#d8f36b;cursor:pointer}
main{max-width:760px;margin:0 auto;padding:16px;display:grid;gap:14px}
.card{background:#fff;border:2px solid #1d231b;border-radius:18px;padding:14px}
.ctx{font-size:12px;text-transform:uppercase;letter-spacing:.04em;opacity:.6}
.pieces{display:flex;gap:8px;overflow-x:auto;margin:10px 0}
.piece{width:110px;flex:none;text-align:center;font-size:12px}
.piece img{width:110px;height:130px;object-fit:contain;background:#f4f5f0;border-radius:10px}
.why{font-style:italic;margin:4px 0 10px}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.row button{font:inherit;border:1.5px solid #1d231b;background:#fff;border-radius:99px;padding:5px 12px;cursor:pointer}
.row button.on{background:#1d231b;color:#fff}
.chips{margin-top:8px;display:none}.chips.show{display:flex}
</style></head><body>
<header><strong>Rate each look as if a stylist showed it to you</strong>
<span id="progress"></span><button id="dl">Download ratings</button></header>
<main id="list"></main>
<script>
const CARDS=${data};const REASONS=${reasons};const STORE='stylist-eval-ratings';
const ratings=JSON.parse(localStorage.getItem(STORE)||'{}');
const save=()=>{localStorage.setItem(STORE,JSON.stringify(ratings));progress()};
const progress=()=>{document.getElementById('progress').textContent=Object.keys(ratings).length+' / '+CARDS.length+' rated'};
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const list=document.getElementById('list');
CARDS.forEach((c,n)=>{
  const el=document.createElement('section');el.className='card';
  el.innerHTML='<div class="ctx">#'+(n+1)+' · '+esc(c.context)+'</div>'+
    '<div class="pieces">'+c.pieces.map(p=>'<div class="piece"><img loading="lazy" src="'+esc(p.image)+'" alt=""><div>'+esc(p.name)+'</div></div>').join('')+'</div>'+
    (c.explanation?'<div class="why">'+esc(c.explanation)+'</div>':'')+
    '<div class="row"><button data-v="up">👍 Would wear</button><button data-v="down">👎 Not for me</button></div>'+
    '<div class="row chips">'+REASONS.map(r=>'<button data-r="'+esc(r)+'">'+esc(r)+'</button>').join('')+'</div>';
  const paint=()=>{const r=ratings[c.key];
    el.querySelectorAll('[data-v]').forEach(b=>b.classList.toggle('on',!!r&&r.verdict===b.dataset.v));
    el.querySelector('.chips').classList.toggle('show',!!r&&r.verdict==='down');
    el.querySelectorAll('[data-r]').forEach(b=>b.classList.toggle('on',!!r&&(r.reasons||[]).includes(b.dataset.r)));};
  el.querySelectorAll('[data-v]').forEach(b=>b.onclick=()=>{ratings[c.key]={caseId:c.caseId,source:c.source,lookIndex:c.lookIndex,verdict:b.dataset.v,reasons:[]};save();paint();});
  el.querySelectorAll('[data-r]').forEach(b=>b.onclick=()=>{const r=ratings[c.key];if(!r)return;const rs=new Set(r.reasons||[]);rs.has(b.dataset.r)?rs.delete(b.dataset.r):rs.add(b.dataset.r);r.reasons=[...rs];save();paint();});
  paint();list.appendChild(el);
});
document.getElementById('dl').onclick=()=>{const blob=new Blob([JSON.stringify(Object.values(ratings),null,2)],{type:'application/json'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='stylist-ratings.json';a.click();};
progress();
</script></body></html>`;
}

// ------------------------------------------------------------------
// Head-to-head review page (people pick between two looks)
// ------------------------------------------------------------------

/**
 * The pairs the judge saw, for people: two looks side by side, sides shuffled per pair, no labels
 * and no captions, three buttons (left / right / about the same). "Download picks" saves JSON for
 * EVAL_HUMAN_PAIRS; each pick is stored by pair key with the winning source.
 */
export function renderPairsHtml(pw: PairwiseRun, imageBase: string): string {
    const rows = pw.pairs.filter((p) => p.decidedBy !== 'code' && p.decidedBy !== 'not judged').flatMap((p, n) => {
        const c = caseById.get(p.caseId);
        if (!c) return [];
        const look = (ids: string[]) => itemsOf(c, ids).map((item) => ({ name: itemName(item), image: imageBase + item.imageUrl }));
        const aiLeft = (n * 7 + p.key.charCodeAt(0)) % 2 === 0;
        return [{ key: p.key, context: `${c.mood.name} · ${c.weather.label}`, left: look(aiLeft ? p.ai : p.rules), right: look(aiLeft ? p.rules : p.ai), leftIs: aiLeft ? 'ai' : 'rules' }];
    });
    const data = JSON.stringify(shuffle(rows)).replace(/</g, '\\u003c');
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Stylist eval: pick the better look</title>
<style>
body{font:15px/1.4 system-ui,sans-serif;margin:0;background:#f4f5f0;color:#1d231b}
header{position:sticky;top:0;background:#1d231b;color:#f4f5f0;padding:12px 16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;z-index:1}
header button,header input{font:inherit;border:0;border-radius:99px;padding:6px 14px}
header button{background:#d8f36b;cursor:pointer}
main{max-width:980px;margin:0 auto;padding:16px;display:grid;gap:14px}
.card{background:#fff;border:2px solid #1d231b;border-radius:18px;padding:14px}
.ctx{font-size:12px;text-transform:uppercase;letter-spacing:.04em;opacity:.6}
.sides{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:10px 0}
.side{border:1.5px solid #d6d9cf;border-radius:14px;padding:8px}
.pieces{display:flex;gap:6px;flex-wrap:wrap}
.piece{width:88px;text-align:center;font-size:11px}
.piece img{width:88px;height:100px;object-fit:contain;background:#f4f5f0;border-radius:8px}
.row{display:flex;gap:8px;flex-wrap:wrap}
.row button{font:inherit;border:1.5px solid #1d231b;background:#fff;border-radius:99px;padding:5px 12px;cursor:pointer}
.row button.on{background:#1d231b;color:#fff}
</style></head><body>
<header><strong>Which look would you rather wear today?</strong>
<input id="rater" placeholder="Your initials" size="10"><span id="progress"></span><button id="dl">Download picks</button></header>
<main id="list"></main>
<script>
const PAIRS=${data};const STORE='stylist-eval-pairs';
const picks=JSON.parse(localStorage.getItem(STORE)||'{}');
const rater=document.getElementById('rater');rater.value=localStorage.getItem(STORE+'-rater')||'';
rater.oninput=()=>localStorage.setItem(STORE+'-rater',rater.value);
const save=()=>{localStorage.setItem(STORE,JSON.stringify(picks));progress()};
const progress=()=>{document.getElementById('progress').textContent=Object.keys(picks).length+' / '+PAIRS.length+' picked'};
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const side=l=>'<div class="pieces">'+l.map(p=>'<div class="piece"><img loading="lazy" src="'+esc(p.image)+'" alt=""><div>'+esc(p.name)+'</div></div>').join('')+'</div>';
const list=document.getElementById('list');
PAIRS.forEach((p,n)=>{
  const el=document.createElement('section');el.className='card';
  el.innerHTML='<div class="ctx">#'+(n+1)+' · '+esc(p.context)+'</div><div class="sides"><div class="side">'+side(p.left)+'</div><div class="side">'+side(p.right)+'</div></div>'+
    '<div class="row"><button data-v="left">Left</button><button data-v="tie">About the same</button><button data-v="right">Right</button></div>';
  const winner=v=>v==='tie'?'tie':v==='left'?p.leftIs:(p.leftIs==='ai'?'rules':'ai');
  const paint=()=>el.querySelectorAll('[data-v]').forEach(b=>b.classList.toggle('on',picks[p.key]?.side===b.dataset.v));
  el.querySelectorAll('[data-v]').forEach(b=>b.onclick=()=>{picks[p.key]={key:p.key,side:b.dataset.v,winner:winner(b.dataset.v)};save();paint();});
  paint();list.appendChild(el);
});
document.getElementById('dl').onclick=()=>{const out=Object.values(picks).map(x=>({key:x.key,winner:x.winner,rater:rater.value||undefined}));
  const blob=new Blob([JSON.stringify(out,null,2)],{type:'application/json'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='stylist-pair-picks-'+(rater.value||'rater')+'.json';a.click();};
progress();
</script></body></html>`;
}
