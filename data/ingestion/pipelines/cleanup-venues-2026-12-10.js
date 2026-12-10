import 'dotenv/config';
import { getDb } from '../db/supabase.js';
import { findIrrelevantNamedVenues, deleteVenues } from '../db/venue-quality.js';
import { eventEngagement } from '../db/venue-engagement.js';
import { recomputeVenueCanDisplay, recomputeCanDisplay } from '../db/funnel.js';
import { normalizeText } from '../scrapers/utils.js';

// One-time data fixes from the 2026-12-10 venue review. The matching
// prevention lives in code (scrapers/utils.js isIrrelevantVenueName,
// luma.js, nycparks.js); this only cleans up what already got in.
//
//   1. Bibliotheque: the bibliothequenyc.com event source (event_sources
//      id 1) was never pinned to a venue, so its events created a second
//      "Bibliotheque" row (37216, no website) beside the OSM row "Bibliotheque
//      Cafe & Winebar" (5585, with the website) at 54 Mercer St. Merge 37216
//      into 5585 and pin the source to 5585 so future scrapes land there too.
//      Also repairs one event whose URL the extractor spliced into another.
//   2. "Building 92" (4293) is the Brooklyn Navy Yard's BLDG 92 exhibition
//      center — renamed so the new bare-building-number rule doesn't catch it.
//   3. Deletes every venue isIrrelevantVenueName() now matches (YMCA/YM-YWHA,
//      senior centers, community boards, "Building 8") together with their
//      events, which ingestion would now drop too. Anything users saved,
//      reviewed or photographed is skipped and listed instead.
//
//   node pipelines/cleanup-venues-2026-12-10.js            dry run
//   node pipelines/cleanup-venues-2026-12-10.js --commit   apply
const COMMIT = process.argv.includes('--commit');
const db = getDb();

const BIBLIOTHEQUE_KEEP = 5585, BIBLIOTHEQUE_DUP = 37216, BIBLIOTHEQUE_SOURCE = 1;
const SPLICED_EVENT = 34876;
const SPLICED_FIX = 'https://tickets.sobamfun.com/events/new-york/beginner-lesson-bibliotheque-2026-12-13';
const BLDG_92 = { id: 4293, from: 'Building 92', to: 'Brooklyn Navy Yard BLDG 92' };

// ---- 1. Bibliotheque
const { data: bib } = await db.from('venues').select('id, name, website_url').in('id', [BIBLIOTHEQUE_KEEP, BIBLIOTHEQUE_DUP]);
const dupStillThere = bib.some(v => v.id === BIBLIOTHEQUE_DUP);
console.log('1. Bibliotheque');
for (const v of bib) console.log(`   #${v.id} "${v.name}" website=${v.website_url ?? '—'}`);
console.log(dupStillThere
  ? `   → merge #${BIBLIOTHEQUE_DUP} into #${BIBLIOTHEQUE_KEEP}, pin event_sources #${BIBLIOTHEQUE_SOURCE} to #${BIBLIOTHEQUE_KEEP}, fix event ${SPLICED_EVENT} URL`
  : '   → already merged');

// ---- 2. BLDG 92
const { data: b92 } = await db.from('venues').select('id, name').eq('id', BLDG_92.id).maybeSingle();
const renameB92 = b92?.name === BLDG_92.from;
console.log(`\n2. #${BLDG_92.id} "${b92?.name}"${renameB92 ? ` → "${BLDG_92.to}"` : ' (nothing to do)'}`);

// ---- 3. Irrelevant-named venues and their events
const irrelevant = (await findIrrelevantNamedVenues(db)).filter(v => !(renameB92 && v.id === BLDG_92.id));
const ids = irrelevant.map(v => v.id);
const { data: events } = ids.length
  ? await db.from('events').select('id, venue_id, title, start_time').in('venue_id', ids)
  : { data: [] };
const engagedEvents = await eventEngagement(db, events.map(e => e.id));
console.log(`\n3. ${irrelevant.length} venue(s) matching isIrrelevantVenueName, ${events.length} event(s) on them:`);
for (const v of irrelevant) {
  const evs = events.filter(e => e.venue_id === v.id);
  console.log(`   #${v.id} ${v.name} — ${v.address}${evs.length ? `  [${evs.length} event(s): ${[...new Set(evs.map(e => e.title))].join(', ')}]` : ''}`);
}
for (const [id, what] of engagedEvents) console.log(`   ! event ${id} kept (${what.join(', ')}) — its venue stays too`);

if (!COMMIT) {
  console.log('\nDry run — nothing written. Re-run with --commit to apply.');
  process.exit(0);
}

// ---------------------------------------------------------------- apply ---
if (dupStillThere) {
  let r = await db.rpc('merge_venue_into', { p_winner_id: BIBLIOTHEQUE_KEEP, p_loser_id: BIBLIOTHEQUE_DUP });
  if (r.error) throw new Error(`merge_venue_into failed: ${r.error.message}`);
  r = await db.from('event_sources').update({ venue_id: BIBLIOTHEQUE_KEEP }).eq('id', BIBLIOTHEQUE_SOURCE);
  if (r.error) throw new Error(`pinning source failed: ${r.error.message}`);
  r = await db.from('events').update({ source_url: SPLICED_FIX, ticket_url: SPLICED_FIX }).eq('id', SPLICED_EVENT);
  if (r.error) console.warn(`  event ${SPLICED_EVENT} URL fix failed: ${r.error.message}`);
}

if (renameB92) {
  const { error } = await db.from('venues')
    .update({ name: BLDG_92.to, normalized_venue_name: normalizeText(BLDG_92.to) }).eq('id', BLDG_92.id);
  if (error) throw new Error(`renaming #${BLDG_92.id} failed: ${error.message}`);
}

const deletableEvents = events.filter(e => !engagedEvents.has(e.id)).map(e => e.id);
if (deletableEvents.length) {
  const { error } = await db.from('events').delete().in('id', deletableEvents);
  if (error) throw new Error(`deleting events failed: ${error.message}`);
}
const { deleted, failed } = await deleteVenues(db, ids);
await recomputeVenueCanDisplay(db);
await recomputeCanDisplay(db);
console.log(`\nDeleted ${deletableEvents.length} event(s) and ${deleted} venue(s).`);
for (const f of failed) console.log(`  kept #${f.id}: ${f.message}`);
