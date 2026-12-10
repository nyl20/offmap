import 'dotenv/config';
import { getDb } from '../db/supabase.js';
import { venuesDueForPoiCheck, lookupVenuePoiType, poiSaysHostOnly, hasVariedProgramming } from '../db/venue-poi-type.js';

// Looks up what kind of business each event-derived place is (Mapbox Search
// Box) and records it in venues.poi_categories. recompute_venue_host_only
// then makes restaurants, cafés and plain bars event locations. See
// db/venue-poi-type.js and supabase/migrations/20261219000000_venue_business_type.sql.
//
// The runner does this for 100 due venues per scrape. This script is for the
// one-time backfill and for spot checks.
//
//   npm run classify-venue-poi-types -- --all            # every legacy/evidence place, then apply
//   npm run classify-venue-poi-types -- --ids 51655      # just these
//   npm run classify-venue-poi-types -- --all --dry-run  # look up and print, write nothing

const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const dryRun = args.includes('--dry-run');
const all = args.includes('--all');
const ids = (flag('--ids') ?? '').split(',').map(Number).filter(Boolean);

const token = process.env.MAPBOX_TOKEN;
if (!token) { console.error('MAPBOX_TOKEN is not set'); process.exit(1); }

const db = getDb();
const venues = await venuesDueForPoiCheck(db, { limit: 5000, ids, all });
if (venues == null) {
  console.error('Apply supabase/migrations/20261219000000_venue_business_type.sql first.');
  process.exit(1);
}
console.log(`Checking ${venues.length} venue(s)${dryRun ? ' (dry run)' : ''}…\n`);

const flagged = [];
let matched = 0;
for (const venue of venues) {
  let result;
  try {
    result = await lookupVenuePoiType(venue, token);
  } catch (err) {
    console.warn(`  [${venue.id}] ${venue.name}: ${err.message}`);
    continue;
  }
  const { match, poiCategoryIds } = result;
  if (match) matched++;
  if (poiSaysHostOnly(poiCategoryIds, venue.categories, hasVariedProgramming(venue))) {
    flagged.push(venue);
    console.log(`  host [${venue.id}] ${venue.name} = ${match.name} {${poiCategoryIds.join(',')}} (${(venue.categories ?? []).join(', ') || 'no category'})`);
  }
  if (!dryRun) {
    const { error } = await db.from('venues')
      .update({ poi_categories: poiCategoryIds, poi_checked_at: new Date().toISOString() })
      .eq('id', venue.id);
    if (error) throw new Error(`update ${venue.id}: ${error.message}`);
  }
  await new Promise(r => setTimeout(r, 150));
}

console.log(`\nMatched ${matched}/${venues.length}. Business type says event location only: ${flagged.length}.`);
if (dryRun) process.exit(0);

const { data, error } = await db.rpc('recompute_venue_host_only', { p_dry_run: false });
if (error) throw new Error(`recompute_venue_host_only: ${error.message}`);
console.log(`\nrecompute_venue_host_only changed ${data.length} venue(s):`);
if (data.length) console.table(data.map(r => ({ id: r.id, name: r.name, host_only: r.now_host_only })));
console.log('Keep one as a place: npm run set-venue-host-only -- --ids N --host-only false');
