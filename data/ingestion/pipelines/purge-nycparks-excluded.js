import 'dotenv/config';
import { getDb } from '../db/supabase.js';
import { eventEngagement } from '../db/venue-engagement.js';
import { purgeOrphanedTemporaryVenues, recomputeVenueCanDisplay, refreshVenueLiveEventCounts } from '../db/funnel.js';
import { excludedParksReason } from '../scrapers/nycparks.js';

// Removes NYC Parks listings already in the DB that the scraper now leaves
// out (fitness classes, senior / rec-center kids programming, virtual
// sessions; see excludedParksReason in scrapers/nycparks.js). insert_event
// never updates an existing row, so a filter change alone wouldn't clear
// them. Events with saves, going, reviews or photos are kept and listed.
// Report-only unless --commit is passed. Safe to re-run.
const commit = process.argv.includes('--commit');
const db = getDb();
const PAGE = 1000;

const rows = [];
for (let from = 0; ; from += PAGE) {
  const { data, error } = await db.from('events')
    .select('id, title, tags, start_time, can_display')
    .eq('source_name', 'NYC Parks')
    .order('id', { ascending: true })
    .range(from, from + PAGE - 1);
  if (error) throw new Error(`fetching NYC Parks events failed: ${error.message}`);
  rows.push(...data);
  if (data.length < PAGE) break;
}

const flagged = rows
  .map(e => ({ ...e, reason: excludedParksReason(e.tags, e.title) }))
  .filter(e => e.reason);
const engaged = await eventEngagement(db, flagged.map(e => e.id));

const byReason = new Map();
for (const e of flagged) {
  const titles = byReason.get(e.reason) ?? new Map();
  titles.set(e.title, (titles.get(e.title) ?? 0) + 1);
  byReason.set(e.reason, titles);
}
console.log(`\nNYC Parks events: ${rows.length}; excluded by the current rules: ${flagged.length}`);
for (const [reason, titles] of byReason) {
  const total = [...titles.values()].reduce((a, b) => a + b, 0);
  console.log(`\n${reason} — ${total} events, ${titles.size} titles:`);
  for (const [title, n] of [...titles].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(3)}  ${title}`);
}
if (engaged.size) {
  console.log(`\nKept because people engaged with them (${engaged.size}):`);
  for (const e of flagged.filter(x => engaged.has(x.id))) {
    console.log(`  [${e.id}] ${e.title} — ${String(e.start_time).slice(0, 16)} (${engaged.get(e.id).join(', ')})`);
  }
}

const ids = flagged.filter(e => !engaged.has(e.id)).map(e => e.id);
if (!commit) {
  console.log(`\nDry run — ${ids.length} events would be deleted. Re-run with --commit to delete.`);
  process.exit(0);
}

let deleted = 0;
for (let i = 0; i < ids.length; i += 200) {
  const chunk = ids.slice(i, i + 200);
  const { error } = await db.from('events').delete().in('id', chunk);
  if (error) console.error(`  delete failed for ${chunk.length} events starting at ${chunk[0]}: ${error.message}`);
  else deleted += chunk.length;
}
console.log(`\nDeleted ${deleted} events.`);

const orphaned = await purgeOrphanedTemporaryVenues(db);
console.log(`Purged ${orphaned ?? 0} orphaned temporary venues.`);
await recomputeVenueCanDisplay(db);
await refreshVenueLiveEventCounts(db);
console.log('Venue display flags and live counts refreshed.');
