import 'dotenv/config';
import fetch from 'node-fetch';
import { load } from 'cheerio';
import { getDb } from '../db/supabase.js';
import { upsertVenue, recomputeVenueHostOnly, recomputeVenueCanDisplay, recomputeCanDisplay } from '../db/funnel.js';
import { isGenericRoomName, isParkMeetingPointName } from '../scrapers/utils.js';
import { HEADERS, buildVenueAddress, parentlessMeetingPointPark } from '../scrapers/nycparks.js';
import { venueEngagement } from '../db/venue-engagement.js';

// One-time cleanup for NYC Parks events that were filed under a generic room
// name ("Dance Room", "Multi-Use Room B", "Gymnasium") instead of the facility
// the room is in. Before scrapers/nycparks.js learned to use the parent
// facility, every room became its own venue, and same-named rooms at
// different rec centers ended up merged into one row — so e.g. a St. John's
// Recreation Center (Brooklyn) class could be pinned at a Lower East Side
// "Dance Room". The same applies to meeting points inside a park (2026-12-10):
// "St. Mary's Annual 5K Start (in St. Mary's Park)", "United Nations Ave South
// Entrance", "Pine Grove" — those move to the park itself, keyed
// "<Park>, <Borough>, NY" like every other park row.
// Events can't be fixed by re-scraping (insert_event is
// ON CONFLICT (source_url) DO NOTHING), so this works per event:
//
//   1. for every event at a room-named venue, fetch its nycgovparks.org page
//      and read the parent facility, street address, borough and coordinates;
//   2. upsert the parent venue (same name/address format the scraper now
//      produces, so future scrapes land on the same row) and move the event;
//   3. delete room venues left with no events.
//
//   node pipelines/repoint-nycparks-rooms.js            dry run: prints the plan
//   node pipelines/repoint-nycparks-rooms.js --commit   applies it
const COMMIT = process.argv.includes('--commit');
const PAGE_SIZE = 1000;
const db = getDb();

async function fetchAll(table, columns, apply = q => q) {
  const rows = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await apply(db.from(table).select(columns).order('id').range(from, from + PAGE_SIZE - 1));
    if (error) throw new Error(`${table} lookup failed: ${error.message}`);
    rows.push(...data);
    if (data.length < PAGE_SIZE) break;
  }
  return rows;
}

// Event detail markup:
//   <span itemprop="name"><strong>Dance Room</strong></span> in <a href="/facilities/…">St. John’s Recreation Center</a>
//   <div itemprop="streetAddress">1251 Prospect Place</div><div itemprop="addressLocality">Brooklyn</div>
//   <a href="//maps.google.com/maps?q=loc:40.6735,-73.9347…">
const sleep = ms => new Promise(r => setTimeout(r, ms));

// nycgovparks.org's WAF answers bursts with HTTP 202 and an empty body (a
// challenge page), which looks like success — retry those with backoff.
async function fetchEventPage(url) {
  for (const wait of [0, 3000, 8000, 20000]) {
    if (wait) await sleep(wait);
    const res = await fetch(url, { headers: HEADERS });
    if (res.status === 404) return { error: 'HTTP 404 (event page gone)' };
    if (res.status !== 200) continue;
    const $ = load(await res.text());
    if ($('[itemprop="location"]').length) return { $ };
  }
  return { error: 'page kept returning a WAF challenge / no location block' };
}

async function readEventLocation(url) {
  const { $, error } = await fetchEventPage(url);
  if (error) return { error };
  const $loc = $('[itemprop="location"]').first();
  const $name = $loc.find('[itemprop="name"]').first();
  const room = $name.text().trim();
  const parent = $name.parent().find('a').first().text().replace(/\s+/g, ' ').trim()
    || $loc.text().match(/\(in\s+([^)]+)\)/)?.[1]?.trim()
    || parentlessMeetingPointPark(room);
  const street = $loc.find('[itemprop="streetAddress"]').first().text().trim()
    || $loc.find('meta[itemprop="streetAddress"]').attr('content') || null;
  const borough = $loc.find('[itemprop="addressLocality"]').first().text().trim() || null;
  const coords = ($loc.find('a[href*="loc:"]').attr('href') ?? '').match(/loc:(-?[\d.]+),(-?[\d.]+)/);
  if (!parent) return { error: `no parent facility on page (room "${room}")` };
  // Same rule as nycparks.js parseEvent: a meeting point's street address is
  // the corner/entrance, so the park is keyed without one.
  const meetingPoint = !isGenericRoomName(room) && isParkMeetingPointName(room);
  return {
    room, parent, borough,
    address: buildVenueAddress(meetingPoint ? null : street, parent, borough),
    lat: coords ? Number(coords[1]) : null,
    lng: coords ? Number(coords[2]) : null,
  };
}

const venues = await fetchAll('venues', 'id, name, address');
const rooms = venues.filter(v => isGenericRoomName(v.name) || isParkMeetingPointName(v.name));
const roomIds = rooms.map(v => v.id);
const roomById = new Map(rooms.map(v => [v.id, v]));
const events = roomIds.length
  ? await fetchAll('events', 'id, venue_id, title, description, tags, category, source_url, source_name', q => q.in('venue_id', roomIds))
  : [];
console.log(`${rooms.length} room/meeting-point-named venues, ${events.length} events on them.\n`);

const moves = [];    // { event, loc }
const skipped = [];  // { event, reason }
for (const event of events) {
  if (event.source_name !== 'NYC Parks' || !event.source_url) {
    skipped.push({ event, reason: `source ${event.source_name}` });
    continue;
  }
  const loc = await readEventLocation(event.source_url);
  if (loc.error) skipped.push({ event, reason: loc.error });
  else moves.push({ event, loc });
  await sleep(600);
}

// Plan, grouped by current room venue → parent facility.
const plan = new Map();
for (const { event, loc } of moves) {
  const key = `${event.venue_id}|${loc.parent}|${loc.address}`;
  if (!plan.has(key)) plan.set(key, { from: roomById.get(event.venue_id), loc, count: 0 });
  plan.get(key).count++;
}
console.log('Planned moves (room venue → parent facility):');
for (const { from, loc, count } of [...plan.values()].sort((a, b) => a.from.id - b.from.id)) {
  const misplaced = from.address && loc.address && from.address.toLowerCase() !== loc.address.toLowerCase();
  console.log(`  #${from.id} "${from.name}" @ ${from.address}  →  "${loc.parent}" @ ${loc.address}  (${count} event${count === 1 ? '' : 's'})${misplaced ? '  [was pinned at the wrong address]' : ''}`);
}
if (skipped.length) {
  console.log(`\nSkipped ${skipped.length} event(s) (left where they are):`);
  for (const { event, reason } of skipped) console.log(`  event ${event.id} at #${event.venue_id} "${roomById.get(event.venue_id)?.name}": ${reason}`);
}
const movedPerRoom = new Map();
for (const { event } of moves) movedPerRoom.set(event.venue_id, (movedPerRoom.get(event.venue_id) ?? 0) + 1);
// Only venues this run actually moved events off. A matching name with no
// events at all is not evidence of anything — the meeting-point patterns
// also match real places from other sources (a bookstore on a "Boulevard",
// "Silver Circle"), which must never be deleted from here.
const emptied = rooms.filter(v => (movedPerRoom.get(v.id) ?? 0) > 0
  && events.filter(e => e.venue_id === v.id).length === movedPerRoom.get(v.id));
console.log(`\n${emptied.length} room venue(s) will have no events left and will be deleted: ${emptied.map(v => `#${v.id} ${v.name}`).join(', ')}`);

if (!COMMIT) {
  console.log('\nDry run — nothing written. Re-run with --commit to apply.');
  process.exit(0);
}

// ---------------------------------------------------------------- apply ---
const parentIds = new Set();
let moved = 0;
for (const { event, loc } of moves) {
  const venueId = await upsertVenue(db, {
    title: event.title, description: event.description, tags: event.tags, category: event.category,
    venue_name: loc.parent, venue_address: loc.address, venue_city: loc.borough,
    venue_region: 'NY', venue_country: 'US', venue_lat: loc.lat, venue_lng: loc.lng,
    source_name: 'NYC Parks',
  });
  const { error } = await db.from('events').update({ venue_id: venueId }).eq('id', event.id);
  if (error) throw new Error(`moving event ${event.id} failed: ${error.message}`);
  parentIds.add(venueId);
  moved++;
}

// The lifetime_event_count trigger only fires on INSERT, so moved events
// don't count toward the parent's permanence. These facilities run weekly
// programs — mark them permanent (stable location, so their events pass the
// display gate) and let the host-only rule keep them out of place lists.
if (parentIds.size) {
  const { error } = await db.from('venues').update({ is_permanent: true, had_recurring_event: true }).in('id', [...parentIds]);
  if (error) throw new Error(`marking parents permanent failed: ${error.message}`);
}

let deleted = 0;
const engaged = await venueEngagement(db, emptied.map(v => v.id));
for (const v of emptied) {
  if (engaged.has(v.id)) { console.warn(`  kept #${v.id} ${v.name}: ${engaged.get(v.id).join(', ')}`); continue; }
  const { count } = await db.from('events').select('id', { count: 'exact', head: true }).eq('venue_id', v.id);
  if (count) continue;
  const { error } = await db.from('venues').delete().eq('id', v.id);
  if (error) console.warn(`  could not delete #${v.id} ${v.name}: ${error.message}`);
  else deleted++;
}

const hostOnly = await recomputeVenueHostOnly(db);
await recomputeVenueCanDisplay(db);
await recomputeCanDisplay(db);
console.log(`\nMoved ${moved} events into ${parentIds.size} facility venue(s); deleted ${deleted} empty room venue(s); host-only flag changed on ${hostOnly ?? 'n/a (migration not applied)'} venue(s).`);
