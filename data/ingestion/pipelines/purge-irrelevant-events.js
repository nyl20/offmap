import 'dotenv/config';
import { getDb } from '../db/supabase.js';
import { eventEngagement } from '../db/venue-engagement.js';
import { purgeOrphanedTemporaryVenues, recomputeVenueCanDisplay, refreshVenueLiveEventCounts } from '../db/funnel.js';
import { isNonEventListing } from '../scrapers/utils.js';

// Removes stored events that today's ingestion rules would never insert
// (2026-12-15 cleanup; safe to re-run):
//   - rows from paused sources (NYC Open Data — see runner.js);
//   - Eventbrite online-only listings (is_online_event, re-checked against
//     Eventbrite's destination API) — they were pinned to the city centre;
//   - services listed as events (isNonEventListing: blood drives,
//     giveaways, job fairs …);
//   - any extra ids given with --ids (one-off manual calls).
// Canceled / postponed listings: run `npm run purge-canceled-events`.
// Events with saves, going, reviews or photos are kept and listed.
//
//   npm run purge-irrelevant-events                    # dry run
//   npm run purge-irrelevant-events -- --commit
//   npm run purge-irrelevant-events -- --ids 123,456 --commit
const args = process.argv.slice(2);
const commit = args.includes('--commit');
const idsArg = args.includes('--ids') ? args[args.indexOf('--ids') + 1] : '';
const extraIds = new Set(idsArg.split(',').map(Number).filter(Boolean));
const PAUSED_SOURCES = ['NYC Open Data'];
const DESTINATION_API = 'https://www.eventbrite.com/api/v3/destination/events/';
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json',
};
const db = getDb();

async function fetchAll(build) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().order('id').range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}

const COLS = 'id, title, source_name, external_id, start_time, can_display';
const flagged = new Map(); // id -> { event, reason }
const flag = (e, reason) => { if (!flagged.has(e.id)) flagged.set(e.id, { e, reason }); };

for (const e of await fetchAll(() => db.from('events').select(COLS).in('source_name', PAUSED_SOURCES))) {
  flag(e, `paused source (${e.source_name})`);
}

const all = await fetchAll(() => db.from('events').select(COLS));
for (const e of all) {
  if (isNonEventListing(e.title)) flag(e, 'service, not an event');
  if (extraIds.has(e.id)) flag(e, 'manual');
}

const eventbrite = all.filter(e => e.source_name === 'Eventbrite' && e.external_id);
for (let i = 0; i < eventbrite.length; i += 40) {
  const batch = eventbrite.slice(i, i + 40);
  const url = `${DESTINATION_API}?event_ids=${batch.map(e => e.external_id).join(',')}&page_size=${batch.length}`;
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) { console.warn(`destination API → HTTP ${res.status}; skipping ${batch.length} events`); continue; }
  const online = new Set(((await res.json())?.events ?? []).filter(x => x.is_online_event).map(x => String(x.id)));
  for (const e of batch) if (online.has(String(e.external_id))) flag(e, 'Eventbrite online-only');
  await new Promise(r => setTimeout(r, 300));
}

const rows = [...flagged.values()];
const engaged = await eventEngagement(db, rows.map(r => r.e.id));
const byReason = {};
for (const { e, reason } of rows) (byReason[reason] ??= []).push(e);
for (const [reason, es] of Object.entries(byReason)) {
  console.log(`\n${reason} — ${es.length}:`);
  for (const e of es) {
    const keep = engaged.get(e.id);
    console.log(`  [${e.id}] ${e.can_display ? 'V' : '-'} ${e.title.slice(0, 80)} — ${String(e.start_time).slice(0, 10)}${keep ? `  (kept: ${keep.join(', ')})` : ''}`);
  }
}

const ids = rows.map(r => r.e.id).filter(id => !engaged.has(id));
if (!commit) {
  console.log(`\nDry run — ${ids.length} events would be deleted. Re-run with --commit to delete.`);
  process.exit(0);
}
let deleted = 0;
for (let i = 0; i < ids.length; i += 200) {
  const chunk = ids.slice(i, i + 200);
  const { error } = await db.from('events').delete().in('id', chunk);
  if (error) console.error(`  delete failed (${chunk.length} from ${chunk[0]}): ${error.message}`);
  else deleted += chunk.length;
}
console.log(`\nDeleted ${deleted} events.`);
console.log(`Purged ${await purgeOrphanedTemporaryVenues(db) ?? 0} orphaned temporary venues.`);
await recomputeVenueCanDisplay(db);
await refreshVenueLiveEventCounts(db);
console.log('Venue display flags and live counts refreshed.');
