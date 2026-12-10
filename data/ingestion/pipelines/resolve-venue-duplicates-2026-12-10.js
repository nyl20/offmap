import 'dotenv/config';
import fs from 'fs';
import { getDb } from '../db/supabase.js';
import { venueEngagement } from '../db/venue-engagement.js';
import { recomputeVenueHostOnly, recomputeVenueCanDisplay, recomputeCanDisplay, refreshVenueLiveEventCounts } from '../db/funnel.js';
import { normalizeText } from '../scrapers/utils.js';

// One-time review (2026-12-10) of the venue_duplicate_candidates queue (it had
// never been reviewed — the Bibliotheque pair sat there since 2026-10-16),
// plus four duplicates created by repoint-luma-venues.js beside rows we
// already had. Per pair: merge the less filled-out row into the more
// filled-out one (merge_venue_into moves events and coalesces missing
// fields), or mark the pair rejected when they're different places.
//
// Each merged-away (name, address) is written to venue_aliases (migration
// 20261219000000_add_venue_aliases.sql) so the next scrape of that source
// lands on the surviving row instead of recreating the loser. Until that
// migration is applied, the aliases are saved to
// data/venue-aliases-2026-12-10.json and inserted by the migration itself.
//
//   node pipelines/resolve-venue-duplicates-2026-12-10.js            dry run
//   node pipelines/resolve-venue-duplicates-2026-12-10.js --commit   apply
const COMMIT = process.argv.includes('--commit');
const db = getDb();

// [winner, loser] — winner is the more filled-out row (website/description/
// image, events, curated/OSM provenance, pinned event source).
const MERGES = [
  [27067, 21627], // Elsewhere ← "Elsewhere - The Hall" (room)
  [27067, 51771], // Elsewhere ← "Elsewhere - Zone One" (room)
  [3943, 28013],  // Lorimoto ← Lorimoto Gallery
  [5839, 27021],  // Angel Orensanz Foundation ← Angel Orensanz
  [42708, 50806], // Pier 36 NYC ← Pier 36
  [47709, 5479],  // Every Thing Goes Book Cafe (W,I) ← Everything Goes Book Cafe
  [27026, 50805], // Harbor NYC Rooftop ← Harbor
  [51413, 51143], // Motte & Bailey (W,D,I) ← Motte & Bailey Booksellers
  [51339, 51020], // Vesper Books & Wine (W,D,I) ← Vesper Books And Wine
  [51265, 51266], // 333 Midland ← Annex Gallery at 333 Midland
  [51331, 51809], // Charles H. Wright Museum ← The Wright Museum
  [38247, 51656], // MAD Radio NYC ← Mad Radio
  [36957, 51927], // House of Yes ← The Onyx Room at House of Yes (room)
  [50931, 51091], // Detroit ← "TBA - Detroit MI USA"
  [41144, 56541], // 99 Scott Ave ← 99 Scott
  [6170, 56523],  // Urban Glass (W,D,I) ← UrbanGlass
  [51368, 56607], // Scarab Club ← "Scarab Club, Farnsworth Street, Detroit, MI, USA"
  [56606, 57881], // Aretha's Jazz Cafe ← "… - Located in the Music Hall"
  [39142, 56623], // Snug Harbor Cultural Center (I) ← Snug Harbor
  [4215, 56494],  // MoCADA Culture Lab II (W,I) ← MoCADA
  [5828, 56489],  // Rizzoli ← Rizzoli Bookstore
  [4071, 58183],  // Lisson Gallery ← Lisson (504/508 W 24th, same gallery)
  [59567, 51032], // Gilly's Clubhouse & Rooftop Detroit ← Gilly's Rooftop Detroit
  [59567, 57951], // Gilly's Clubhouse & Rooftop Detroit ← Gilly's Clubhouse
  [39048, 58371], // Brooklyn Public Library - Flatbush ← "… Flatbush Branch"
  [4663, 60713],  // Goddard Riverside Bernie Wohl Center ← The Bernie Wohl Center at Goddard Riverside
  [6439, 60681],  // Arts on Site ← Arts On Site NYC, Inc.
  [60691, 57823], // Ripley-Grier Studios ← Ripley- Grier Casting Studios
  [5491, 60721],  // Strand Bookstore ← Strand Book Store
  [51253, 60841], // Detroit Institute of Arts ← Detroit Institute of Art
  [56605, 60820], // 6221 Merriman Rd ← "6221 Merriman Rd, Garden City, MI …"
  [59612, 60701], // Herald Square ← "Near Herald Square, Address in email …"
  [51814, 59506], // The Congregation ← The Congregation Detroit
  [1254, 40050],  // Bryant Park (curated; renamed below) ← Bryant Park
  [39772, 50654], // Eden NYC ← Eden
  [39693, 51671], // Nightclub 101 ← Night Club 101
  [67406, 56573], // The Rectory ← The Rectory Detroit
  [50607, 68122], // TBA - Loosie's ← TBA - LOOSIE'S (renamed below)
  [50995, 68208], // TV Lounge ← T V Lounge
  [50994, 68259], // Tangent Gallery ← Tangent Gallery & Hastings Street Ballroom
  // Created by repoint-luma-venues.js beside an existing row:
  [55799, 69626], // Metropolitan Museum of Art ← The Metropolitan Museum of Art
  [56500, 69610], // 166 Crosby St ← 166 Crosby St 11th floor
  [69660, 56335], // Radegast Hall & Biergarten ← Radegast Hall
  [69609, 51835], // Michigan Central ← Michigan Central Station East Entrance
];

// Same-looking but different places — marked rejected so they aren't re-queued.
const REJECTS = {
  793:  'different addresses (234 vs 236 6th St)',
  801:  'museum vs the Seaport district',
  892:  'different businesses/addresses (19 vs 9 E Cross St)',
  916:  'Brooklyn Bridge Park Pier 1 vs 1 Hotel',
  1288: 'different addresses (290 vs 215 W Nine Mile Rd)',
  1294: 'different addresses (432 vs 434 E 9th St)',
  1706: 'different addresses (44 vs 10 Wilson Ave)',
};

// Winner names to fix after the merge.
const RENAMES = {
  1254:  'Bryant Park',          // was "Bryant Park Lawn"
  50607: "Loosie's",              // was "TBA - Loosie’s (145 Bowery New York, NY)"
  4215:  'MoCADA',                // was "MoCADA  Culture Lab II"
};

const ids = [...new Set(MERGES.flat())];
const { data: rows, error } = await db.from('venues').select('id, name, address').in('id', ids);
if (error) throw new Error(error.message);
const byId = new Map(rows.map(v => [v.id, v]));
const missing = ids.filter(id => !byId.has(id));
if (missing.length) console.log(`Already gone (skipped): ${missing.join(', ')}`);

const losers = MERGES.map(([, l]) => l).filter(id => byId.has(id));
const engaged = await venueEngagement(db, losers);

console.log('Merges (winner ← loser):');
for (const [w, l] of MERGES) {
  if (!byId.has(w) || !byId.has(l)) continue;
  console.log(`  #${w} "${byId.get(w).name}"  ←  #${l} "${byId.get(l).name}"${engaged.has(l) ? `  [loser has ${engaged.get(l).join(', ')} — moved to winner]` : ''}`);
}
console.log('\nRejected (not duplicates):');
for (const [id, note] of Object.entries(REJECTS)) console.log(`  candidate ${id}: ${note}`);
console.log('\nRenames:');
for (const [id, name] of Object.entries(RENAMES)) console.log(`  #${id} "${byId.get(Number(id))?.name}" → "${name}"`);

if (!COMMIT) {
  console.log('\nDry run — nothing written. Re-run with --commit to apply.');
  process.exit(0);
}

// ---------------------------------------------------------------- apply ---
// References merge_venue_into doesn't move (it only moves events/series) —
// moved here so the loser's delete doesn't cascade them away.
const MOVABLE = [['saved_venues', 'venue_id'], ['been_venues', 'venue_id'], ['reviews', 'venue_id'],
  ['venue_event_photos', 'venue_id'], ['organizers', 'home_venue_id'], ['event_sources', 'venue_id']];

const aliases = [];
let merged = 0;
for (const [w, l] of MERGES) {
  const winner = byId.get(w), loser = byId.get(l);
  if (!winner || !loser) continue;
  if (engaged.has(l)) {
    for (const [table, col] of MOVABLE) {
      const { error } = await db.from(table).update({ [col]: w }).eq(col, l);
      // A unique (user, venue) clash means the user already has it on the winner.
      if (error && !/duplicate key/i.test(error.message)) throw new Error(`${table}: ${error.message}`);
    }
  }
  const { error } = await db.rpc('merge_venue_into', { p_winner_id: w, p_loser_id: l });
  if (error) throw new Error(`merge #${l} into #${w} failed: ${error.message}`);
  aliases.push({ name: loser.name, address: loser.address, venue_id: w });
  merged++;
}

for (const [id, note] of Object.entries(REJECTS)) {
  const { error } = await db.from('venue_duplicate_candidates')
    .update({ status: 'rejected', reviewed_at: new Date().toISOString(), reviewed_note: note })
    .eq('id', Number(id)).eq('status', 'pending');
  if (error) throw new Error(`rejecting candidate ${id} failed: ${error.message}`);
}

for (const [id, name] of Object.entries(RENAMES)) {
  const old = byId.get(Number(id));
  const { error } = await db.from('venues').update({ name, normalized_venue_name: normalizeText(name) }).eq('id', Number(id));
  if (error) throw new Error(`renaming #${id} failed: ${error.message}`);
  if (old) aliases.push({ name: old.name, address: old.address, venue_id: Number(id) });
}

const file = new URL('../data/venue-aliases-2026-12-10.json', import.meta.url);
fs.writeFileSync(file, JSON.stringify(aliases, null, 2) + '\n');

await refreshVenueLiveEventCounts(db);
await recomputeVenueHostOnly(db);
await recomputeVenueCanDisplay(db);
await recomputeCanDisplay(db);
console.log(`\nMerged ${merged} pair(s), rejected ${Object.keys(REJECTS).length}, renamed ${Object.keys(RENAMES).length}. Aliases saved to ${file.pathname}`);
