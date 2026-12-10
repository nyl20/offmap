import 'dotenv/config';
import { getDb } from '../db/supabase.js';
import { upsertVenue, recomputeVenueHostOnly, recomputeVenueCanDisplay, recomputeCanDisplay, refreshVenueLiveEventCounts } from '../db/funnel.js';
import { venueEngagement } from '../db/venue-engagement.js';
import { lumaVenueFields } from '../scrapers/luma.js';
import { isIrrelevantVenueName } from '../scrapers/utils.js';
import { getMarket, inBbox } from '../config/markets.js';

// One-time cleanup (2026-12-10) for venues created by scrapers/luma.js
// before it read the real place from geo_address_info. It used to name every
// event's venue after its neighborhood (`sublocality`), so all Luma events
// in SoHo were merged into one "SoHo" venue wherever they actually were, and
// gave that venue the event HOST's website/avatar/bio (SoHo → doors.nyc,
// Glendale → nycdga.org). Every such venue has geocode_provider = 'Luma'.
//
// insert_event is ON CONFLICT (source_url) DO NOTHING, so a re-scrape won't
// move existing events. Per event, this:
//   1. re-reads the event from api.lu.ma/event/get and builds its venue the
//      way luma.js now does (real place, or the "New York"/"Detroit" area pin
//      when Luma hides the address), upserts it and moves the event;
//   2. clears the host-derived website/description/image from the Luma
//      venues that still have events (non-Luma events, e.g. Eventbrite's
//      "New York" rows, stay put);
//   3. deletes Luma venues left with no events, unless users saved/reviewed
//      them (db/venue-engagement.js).
//
//   node pipelines/repoint-luma-venues.js            dry run: prints the plan
//   node pipelines/repoint-luma-venues.js --commit   applies it
const COMMIT = process.argv.includes('--commit');
const db = getDb();
const sleep = ms => new Promise(r => setTimeout(r, ms));

const { data: lumaVenues, error: vErr } = await db
  .from('venues').select('id, name, market, website_url, description, image_url')
  .eq('geocode_provider', 'Luma').order('id');
if (vErr) throw new Error(vErr.message);
const venueById = new Map(lumaVenues.map(v => [v.id, v]));
const ids = lumaVenues.map(v => v.id);

const { data: events, error: eErr } = await db
  .from('events').select('id, venue_id, title, description, tags, category, external_id, source_name, source_url')
  .in('venue_id', ids).order('id');
if (eErr) throw new Error(eErr.message);
console.log(`${lumaVenues.length} Luma-created venues, ${events.length} events on them.\n`);

async function fetchLumaEvent(apiId) {
  for (const wait of [0, 2000, 6000]) {
    if (wait) await sleep(wait);
    const res = await fetch(`https://api.lu.ma/event/get?event_api_id=${encodeURIComponent(apiId)}`, { headers: { accept: 'application/json' } });
    if (res.status === 404) return { error: 'HTTP 404 (event gone)' };
    if (res.ok) return { data: await res.json() };
  }
  return { error: 'Luma API kept failing' };
}

const moves = [];   // { event, venue: row fields }
const skipped = []; // { event, reason }
for (const event of events) {
  if (event.source_name !== 'Luma' || !event.external_id) {
    skipped.push({ event, reason: `source ${event.source_name}` });
    continue;
  }
  const { data, error } = await fetchLumaEvent(event.external_id);
  if (error) { skipped.push({ event, reason: error }); continue; }
  const market = venueById.get(event.venue_id)?.market ?? 'nyc';
  const geo = data.event?.geo_address_info;
  const fields = lumaVenueFields(geo, market);
  if (isIrrelevantVenueName(fields.venue_name)) {
    skipped.push({ event, reason: `real venue "${fields.venue_name}" is on the irrelevant-name list` });
    continue;
  }
  const lat = Number(data.event?.coordinate?.latitude);
  const lng = Number(data.event?.coordinate?.longitude);
  const coordsOk = !fields.area_pin && Number.isFinite(lat) && Number.isFinite(lng)
    && inBbox(lat, lng, getMarket(market).coreBbox);
  moves.push({
    event,
    venue: {
      venue_name: fields.venue_name, venue_address: fields.venue_address, venue_city: fields.venue_city,
      venue_region: geo?.region_short ?? geo?.region ?? null, venue_country: geo?.country_code ?? 'US',
      venue_lat: coordsOk ? lat : null, venue_lng: coordsOk ? lng : null, market,
    },
  });
  await sleep(300);
}

console.log('Planned moves:');
for (const { event, venue } of moves) {
  const from = venueById.get(event.venue_id);
  console.log(`  event ${event.id} "${event.title.slice(0, 60)}"\n      #${from.id} "${from.name}"  →  "${venue.venue_name}" @ ${venue.venue_address}`);
}
if (skipped.length) {
  console.log(`\nLeft where they are (${skipped.length}):`);
  for (const { event, reason } of skipped) console.log(`  event ${event.id} at #${event.venue_id} "${venueById.get(event.venue_id)?.name}": ${reason}`);
}

const stays = new Set(skipped.map(s => s.event.venue_id));
const toDelete = lumaVenues.filter(v => !stays.has(v.id));
const engaged = await venueEngagement(db, toDelete.map(v => v.id));
const deletable = toDelete.filter(v => !engaged.has(v.id));
const toClear = lumaVenues.filter(v => !deletable.some(d => d.id === v.id) && (v.website_url || v.description || v.image_url));
console.log(`\n${deletable.length} Luma venue(s) will have no events left and will be deleted: ${deletable.map(v => `#${v.id} ${v.name}`).join(', ')}`);
for (const v of toDelete.filter(v => engaged.has(v.id))) console.log(`  kept #${v.id} ${v.name}: ${engaged.get(v.id).join(', ')}`);
console.log(`${toClear.length} kept Luma venue(s) will have the host's website/description/image cleared: ${toClear.map(v => `#${v.id} ${v.name} (${v.website_url ?? '-'})`).join(', ')}`);

if (!COMMIT) {
  console.log('\nDry run — nothing written. Re-run with --commit to apply.');
  process.exit(0);
}

// ---------------------------------------------------------------- apply ---
const targets = new Set();
for (const { event, venue } of moves) {
  const venueId = await upsertVenue(db, {
    title: event.title, description: event.description, tags: event.tags, category: event.category,
    ...venue, source_name: 'Luma',
  });
  const { error } = await db.from('events').update({ venue_id: venueId }).eq('id', event.id);
  if (error) throw new Error(`moving event ${event.id} failed: ${error.message}`);
  targets.add(venueId);
}

for (const v of toClear) {
  const { error } = await db.from('venues').update({ website_url: null, description: null, image_url: null }).eq('id', v.id);
  if (error) throw new Error(`clearing #${v.id} failed: ${error.message}`);
}

let deleted = 0;
for (const v of deletable) {
  const { count } = await db.from('events').select('id', { count: 'exact', head: true }).eq('venue_id', v.id);
  if (count) { console.warn(`  kept #${v.id} ${v.name}: still has ${count} event(s)`); continue; }
  const { error } = await db.from('venues').delete().eq('id', v.id);
  if (error) console.warn(`  could not delete #${v.id} ${v.name}: ${error.message}`);
  else deleted++;
}

await refreshVenueLiveEventCounts(db);
await recomputeVenueHostOnly(db);
await recomputeVenueCanDisplay(db);
await recomputeCanDisplay(db);
console.log(`\nMoved ${moves.length} events onto ${targets.size} venue(s); cleared host data on ${toClear.length}; deleted ${deleted} Luma venue(s).`);
