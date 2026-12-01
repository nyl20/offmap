import 'dotenv/config';
import { getDb } from '../db/supabase.js';
import { findGooglePlacesWebsiteMatches, applyGooglePlacesWebsiteMatches } from '../db/backfill-google-places-website.js';

// Dry-run by default — pass --apply to actually write the matched
// website_url values. One billable Text Search (Enterprise SKU) call per
// candidate venue.
const apply = process.argv.includes('--apply');

if (!process.env.GOOGLE_PLACES_API_KEY) {
  console.log('GOOGLE_PLACES_API_KEY not set — enable "Places API (New)" in a Google Cloud project, create an API key, and set it to run this backfill. Skipping.');
  process.exit(0);
}

const db = getDb();

console.log('Looking up Google Places websites for venues with no website and no image…');
const matches = await findGooglePlacesWebsiteMatches(db);

console.log(`\n=== Proposed website matches: ${matches.length} ===`);
matches.forEach((m) => console.log(`  [${m.venueId}] ${m.venueName} -> ${m.candidateName}\n      ${m.websiteUrl}`));

if (!apply) {
  console.log('\nDry run only — review the matches above, then re-run with --apply to write them.');
} else {
  const { applied, failed } = await applyGooglePlacesWebsiteMatches(db, matches);
  console.log(`\nApplied website_url to ${applied} venue(s).`);
  if (failed.length) console.log(`${failed.length} failed:`, failed);
}
