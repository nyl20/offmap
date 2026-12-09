import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { getDb } from '../db/supabase.js';

// Review venues that became places under the OLD permanence rule (2 events,
// or 1 recurring one) but wouldn't qualify under the varied-programming
// rule from supabase/migrations/20261213000000_venue_series_evidence.sql
// (>= 3 distinct event series, >= 2 distinct exhibitions, or an approved
// venue-business organizer claim).
//
// These rows are permanence_source = 'legacy'. Their purged event history
// can't be rebuilt, so their series counts undercount and the rule never
// flips them automatically. This script lists them; a human picks which
// ones to make host-only.
//
//   npm run audit-venue-permanence                         # report
//   npm run audit-venue-permanence -- --out report.csv     # report + CSV
//   npm run audit-venue-permanence -- --commit --ids 12,34 # make those host-only
//
// --commit sets is_host_only = true AND host_only_locked = true (same lock
// pipelines/set-venue-host-only.js uses), so no rule touches them again.
// Events at those venues keep displaying; the venue just stops being a
// standalone place. Undo with: npm run set-venue-host-only -- --ids 12,34 --host-only false
//
// Venues users have saved / marked been / reviewed / photographed are listed
// separately and refused by --commit unless --include-engaged is passed.

const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const commit = args.includes('--commit');
const includeEngaged = args.includes('--include-engaged');
const outPath = flag('--out');
const commitIds = (flag('--ids') ?? '').split(',').map(Number).filter(Boolean);

const MIN_SERIES = 3;
const MIN_EXHIBITIONS = 2;
const PAGE_SIZE = 1000;
const CHUNK = 200;

const db = getDb();

const { error: colErr } = await db.from('venues').select('permanence_source, is_host_only').limit(1);
if (colErr) {
  console.error('Apply supabase/migrations/20261212000000_add_venue_host_only.sql and 20261213000000_venue_series_evidence.sql first.');
  process.exit(1);
}

// Ordered pagination — see fetchAllVenues in db/venue-quality.js for why.
async function fetchAll(build) {
  const rows = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await build().range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    rows.push(...data);
    if (data.length < PAGE_SIZE) return rows;
  }
}

function chunks(list) {
  const out = [];
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
  return out;
}

async function countBy(table, ids) {
  const counts = new Map();
  for (const part of chunks(ids)) {
    const rows = await fetchAll(() => db.from(table).select('venue_id').in('venue_id', part).order('venue_id'));
    for (const r of rows) counts.set(r.venue_id, (counts.get(r.venue_id) ?? 0) + 1);
  }
  return counts;
}

const venues = await fetchAll(() => db.from('venues')
  .select('id, name, address, categories, lifetime_event_count, distinct_series_count, exhibition_series_count, live_event_count, can_display')
  .eq('is_permanent', true)
  .eq('permanence_source', 'legacy')
  .eq('is_host_only', false)
  .eq('host_only_locked', false)
  .order('id'));

const claimed = new Set(
  (await fetchAll(() => db.from('organizers')
    .select('home_venue_id')
    .eq('organizer_type', 'venue_business')
    .eq('status', 'approved')
    .not('home_venue_id', 'is', null)
    .order('home_venue_id')))
    .map(o => o.home_venue_id),
);

const failing = venues.filter(v =>
  v.distinct_series_count < MIN_SERIES
  && v.exhibition_series_count < MIN_EXHIBITIONS
  && !claimed.has(v.id));
const ids = failing.map(v => v.id);

const [saves, beens, reviews, photos] = await Promise.all([
  countBy('saved_venues', ids),
  countBy('been_venues', ids),
  countBy('reviews', ids),
  countBy('venue_event_photos', ids),
]);

const titles = new Map();
for (const part of chunks(ids)) {
  const rows = await fetchAll(() => db.from('events').select('venue_id, title').in('venue_id', part).order('id'));
  for (const r of rows) {
    const set = titles.get(r.venue_id) ?? new Set();
    set.add(r.title);
    titles.set(r.venue_id, set);
  }
}

const report = failing.map(v => {
  const engagement = {
    saves: saves.get(v.id) ?? 0,
    been: beens.get(v.id) ?? 0,
    reviews: reviews.get(v.id) ?? 0,
    photos: photos.get(v.id) ?? 0,
  };
  return {
    ...v,
    ...engagement,
    engaged: Object.values(engagement).some(n => n > 0),
    titles: [...(titles.get(v.id) ?? [])],
  };
});

function print(v) {
  const cats = (v.categories ?? []).join(', ') || 'no category';
  const engagement = v.engaged ? `  saves ${v.saves} · been ${v.been} · reviews ${v.reviews} · photos ${v.photos}` : '';
  console.log(`  [${v.id}] ${v.name} — ${v.address} (${cats})`);
  console.log(`      lifetime ${v.lifetime_event_count} · series ${v.distinct_series_count} · exhibitions ${v.exhibition_series_count} · live ${v.live_event_count}${engagement}`);
  if (v.titles.length) console.log(`      current events: ${v.titles.slice(0, 5).join(' | ')}${v.titles.length > 5 ? ` (+${v.titles.length - 5})` : ''}`);
}

const clean = report.filter(v => !v.engaged);
const engaged = report.filter(v => v.engaged);

console.log(`\nLegacy places checked: ${venues.length}. Failing the varied-programming rule: ${report.length}.`);
console.log('Series counts only cover events still in the table, so these undercount. Judge by name, not by the numbers alone.');

console.log(`\n=== Candidates to make host-only (no user engagement): ${clean.length} ===`);
clean.forEach(print);

console.log(`\n=== Users have engaged with these — leave as places unless clearly wrong: ${engaged.length} ===`);
engaged.forEach(print);

if (outPath) {
  const esc = s => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const header = 'id,name,address,categories,lifetime_event_count,distinct_series_count,exhibition_series_count,live_event_count,saves,been,reviews,photos,current_titles';
  const lines = report.map(v => [
    v.id, esc(v.name), esc(v.address), esc((v.categories ?? []).join('; ')),
    v.lifetime_event_count, v.distinct_series_count, v.exhibition_series_count, v.live_event_count,
    v.saves, v.been, v.reviews, v.photos, esc(v.titles.join(' | ')),
  ].join(','));
  writeFileSync(outPath, [header, ...lines].join('\n'));
  console.log(`\nWrote ${report.length} rows to ${outPath}`);
}

if (!commit) {
  console.log('\nReport only. To make specific venues host-only: --commit --ids 1,2,3');
  process.exit(0);
}

if (!commitIds.length) {
  console.error('\n--commit needs --ids: pick the venues from the report above.');
  process.exit(1);
}

const byId = new Map(report.map(v => [v.id, v]));
const notInReport = commitIds.filter(id => !byId.has(id));
const engagedIds = commitIds.filter(id => byId.get(id)?.engaged);
if (notInReport.length) {
  console.error(`\nNot in this report (already host-only, locked, or not legacy): ${notInReport.join(', ')}`);
  process.exit(1);
}
if (engagedIds.length && !includeEngaged) {
  console.error(`\nUsers have engaged with: ${engagedIds.join(', ')}. Pass --include-engaged to change them anyway.`);
  process.exit(1);
}

const { error } = await db.from('venues')
  .update({ is_host_only: true, host_only_locked: true })
  .in('id', commitIds);
if (error) throw new Error(`update failed: ${error.message}`);

const { data: after } = await db.from('venues')
  .select('id, name, is_permanent, is_host_only, host_only_locked, can_display')
  .in('id', commitIds);
console.log(`\nMade ${commitIds.length} venue(s) host-only:`);
console.table(after);
