// Read-only report on scrape health and per-source yield, used to tune the
// tier lists in scripts/run-daily-scrape.sh. Writes nothing.
//
//   node scripts/scrape-stats.mjs              # last 7 days
//   node scripts/scrape-stats.mjs --days=30
//
// Sections:
//   1. scrape_runs per source: runs, finished, new events (inserted_count —
//      duplicates count as skipped), zero-yield runs, runs whose error was a
//      timeout / dropped connection (the signature of the Mac sleeping
//      mid-run), median and max minutes.
//   2. Lead time for events first seen in the last 20h: share that are over
//      within 24h/48h/72h/7d of first being seen — what a source's run
//      frequency risks missing. Only the latest batch is used because
//      purge_past_events() deletes past events, which would hide short-lead
//      events from older batches.
import dotenv from 'dotenv';
import { getDb } from '../db/supabase.js';

dotenv.config({ path: new URL('../.env', import.meta.url) });
const days = Number(process.argv.find(a => a.startsWith('--days='))?.split('=')[1] ?? 7);
const db = getDb();

async function all(table, cols, filter) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await filter(db.from(table).select(cols)).range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}
const med = a => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : null);
const SLEEP_LIKE = /timed out|fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|socket/i;

const since = new Date(Date.now() - days * 864e5).toISOString();
const runs = await all('scrape_runs',
  'source_name,started_at,finished_at,inserted_count,error_count,error_message',
  q => q.gte('started_at', since).order('started_at'));

const bySrc = {};
for (const r of runs) {
  const s = (bySrc[r.source_name] ??= { runs: 0, fin: 0, ins: 0, zero: 0, net: 0, err: 0, mins: [] });
  s.runs++;
  if (r.error_message && SLEEP_LIKE.test(r.error_message)) s.net++;
  else if (r.error_message || r.error_count > 0) s.err++;
  if (!r.finished_at) continue;
  s.fin++;
  s.ins += r.inserted_count;
  if (r.inserted_count === 0) s.zero++;
  s.mins.push((new Date(r.finished_at) - new Date(r.started_at)) / 60000);
}

console.log(`\n=== scrape_runs, last ${days} days (since ${since.slice(0, 10)}) ===`);
console.log('source'.padEnd(32), 'runs  fin  newTot newAvg  zero  netFail  otherErr  medMin  maxMin');
for (const [k, s] of Object.entries(bySrc).sort((a, b) => b[1].ins - a[1].ins)) {
  console.log(k.padEnd(32),
    String(s.runs).padStart(4), String(s.fin).padStart(4),
    String(s.ins).padStart(7), (s.fin ? (s.ins / s.fin).toFixed(1) : '-').padStart(6),
    String(s.zero).padStart(5), String(s.net).padStart(8), String(s.err).padStart(9),
    (med(s.mins)?.toFixed(1) ?? '-').padStart(7), (s.mins.length ? Math.max(...s.mins).toFixed(0) : '-').padStart(7));
}
const totalNet = Object.values(bySrc).reduce((n, s) => n + s.net, 0);
if (totalNet) console.log(`\n${totalNet} run(s) failed on a timeout or dropped connection — if they cluster in one night, the Mac was probably asleep (pmset -g log | grep -i sleep).`);

const leadSince = new Date(Date.now() - 20 * 36e5).toISOString();
const evs = await all('events', 'source_name,source_fetched_at,start_time,end_time',
  q => q.gte('source_fetched_at', leadSince));
const L = {};
for (const e of evs) {
  const s = (L[e.source_name] ??= { n: 0, h24: 0, h48: 0, h72: 0, d7: 0 });
  const start = new Date(e.start_time);
  const end = e.end_time ? new Date(e.end_time) : null;
  const hoursLeft = ((end && end > start ? end : start) - new Date(e.source_fetched_at)) / 36e5;
  s.n++;
  if (hoursLeft < 24) s.h24++;
  if (hoursLeft < 48) s.h48++;
  if (hoursLeft < 72) s.h72++;
  if (hoursLeft < 168) s.d7++;
}
console.log('\n=== events first seen in the last 20h: % over within N hours of first seen ===');
console.log('source'.padEnd(32), '    n  <24h  <48h  <72h   <7d');
for (const [k, s] of Object.entries(L).sort((a, b) => b[1].n - a[1].n)) {
  const p = x => `${(100 * x / s.n).toFixed(0)}%`.padStart(5);
  console.log(k.padEnd(32), String(s.n).padStart(5), p(s.h24), p(s.h48), p(s.h72), p(s.d7));
}
process.exit(0);
