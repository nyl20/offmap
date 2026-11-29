import 'dotenv/config';
import { getDb } from '../db/supabase.js';
import { findWikidataImageMatches, applyWikidataImageMatches } from '../db/backfill-wikidata-images.js';

// Dry-run by default — pass --apply to actually write the matched
// image_url values. One request per candidate venue against a shared
// public SPARQL endpoint, so this can take a while on a large table.
const apply = process.argv.includes('--apply');

const db = getDb();

console.log('Looking up Wikidata/Wikimedia Commons images for museum- and park-type venues missing a photo (one request per venue against a public endpoint — may take a while)…');
const matches = await findWikidataImageMatches(db);

console.log(`\n=== Proposed Wikidata image matches: ${matches.length} ===`);
matches.forEach((m) => console.log(`  [${m.venueId}] ${m.venueName} -> ${m.wikidataLabel} (${m.wikidataItem})\n      ${m.imageUrl}`));

if (!apply) {
  console.log('\nDry run only — review the matches above, then re-run with --apply to write them.');
} else {
  const { applied, failed } = await applyWikidataImageMatches(db, matches);
  console.log(`\nApplied image_url to ${applied} venue(s).`);
  if (failed.length) console.log(`${failed.length} failed:`, failed);
}
