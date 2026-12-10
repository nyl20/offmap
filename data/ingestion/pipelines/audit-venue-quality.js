import 'dotenv/config';
import { getDb } from '../db/supabase.js';
import {
  findIrrelevantNamedVenues,
  findVisitorCenterVenues,
  findGenericMunicipalFacilityVenues,
  findNeighborhoodPlaceholderVenues,
  findGenericSingleCategoryShopVenues,
  findParkMeetingPointVenues,
  findOsmCommunityCentreLeftovers,
  findUnpinnedEventSources,
  findPendingDuplicateCandidates,
  deleteVenues,
} from '../db/venue-quality.js';

// Dry-run by default — pass --commit to delete the high-confidence bucket
// (street segments, parking lots, veterans posts, playgrounds, virtual
// placeholders). The other buckets are report-only, always: they mix real
// destinations with junk and need a human to pick IDs, not a keyword match.
const commit = process.argv.includes('--commit');

function printVenue(v) {
  const cats = (v.categories ?? []).join(', ');
  const flag = v.can_display ? 'VISIBLE' : 'hidden';
  console.log(`  [${v.id}] ${v.name} — ${v.address} (${cats}) [${flag}]`);
}

const db = getDb();

const irrelevant = await findIrrelevantNamedVenues(db);
console.log(`\n=== Names isIrrelevantVenueName blocks (street segments, parking lots, veterans posts, playgrounds, YMCAs, senior centers, community boards, …): ${irrelevant.length} ===`);
irrelevant.forEach(printVenue);
if (!commit) {
  console.log('\nDry run only — re-run with --commit to delete these.');
} else if (irrelevant.length) {
  const { deleted, failed } = await deleteVenues(db, irrelevant.map(v => v.id));
  console.log(`\nDeleted ${deleted} venue(s).`);
  if (failed.length) {
    console.log(`${failed.length} could not be deleted (likely still referenced by an event):`);
    for (const f of failed) console.log(`  [${f.id}] ${f.message}`);
  }
}

const visitorCenters = await findVisitorCenterVenues(db);
console.log(`\n=== Visitor centers (report only — review individually, some are real attractions): ${visitorCenters.length} ===`);
visitorCenters.forEach(printVenue);

const municipal = await findGenericMunicipalFacilityVenues(db);
console.log(`\n=== Generic community/rec/senior centers & pools (report only): ${municipal.length} ===`);
municipal.forEach(printVenue);

const neighborhoods = await findNeighborhoodPlaceholderVenues(db);
console.log(`\n=== Neighborhood-as-venue (report only): ${neighborhoods.length} ===`);
neighborhoods.forEach(printVenue);

const shops = await findGenericSingleCategoryShopVenues(db);
console.log(`\n=== Generic single-category OSM shops/craft studios (report only — mixes real destinations with junk, review by name): ${shops.length} ===`);
shops.forEach(printVenue);

const meetingPoints = await findParkMeetingPointVenues(db);
console.log(`\n=== Park meeting points holding NYC Parks events (report only — npm run repoint-nycparks-rooms, or add to PARENTLESS_MEETING_POINT_PARKS): ${meetingPoints.length} ===`);
meetingPoints.forEach(printVenue);

const ccLeftovers = await findOsmCommunityCentreLeftovers(db);
console.log(`\n=== OSM community-centre leftovers, never had an event (report only — review by name): ${ccLeftovers.length} ===`);
ccLeftovers.forEach(printVenue);

const unpinned = await findUnpinnedEventSources(db);
console.log(`\n=== Active event sources with no pinned venue (pin single-venue sites): ${unpinned.length} ===`);
for (const s of unpinned) console.log(`  [source ${s.id}] ${s.url} (${s.platform ?? 'generic'})`);

const dupes = await findPendingDuplicateCandidates(db);
console.log(`\n=== Unreviewed near-duplicate venue pairs: ${dupes.length} ===`);
for (const d of dupes) console.log(`  [${d.id}] ${d.similarity?.toFixed(2)}  #${d.a?.id} ${d.a?.name}  ⇄  #${d.b?.id} ${d.b?.name}  — ${d.a?.address}`);
