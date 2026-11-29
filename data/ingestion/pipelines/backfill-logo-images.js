import 'dotenv/config';
import { getDb } from '../db/supabase.js';
import { findLogoImageMatches, applyLogoImageMatches } from '../db/backfill-logo-images.js';

// Dry-run by default — pass --apply to actually write the matched
// image_url values.
const apply = process.argv.includes('--apply');

if (!process.env.LOGO_DEV_PUBLISHABLE_KEY) {
  console.log('LOGO_DEV_PUBLISHABLE_KEY not set — sign up free at https://logo.dev and set it to run this backfill. Skipping.');
  process.exit(0);
}

const db = getDb();

console.log('Looking up Logo.dev brand logos for venues with a website but no image…');
const matches = await findLogoImageMatches(db);

console.log(`\n=== Proposed logo matches: ${matches.length} ===`);
matches.forEach((m) => console.log(`  [${m.venueId}] ${m.venueName} (${m.domain})\n      ${m.imageUrl}`));

if (!apply) {
  console.log('\nDry run only — review the matches above, then re-run with --apply to write them.');
} else {
  const { applied, failed } = await applyLogoImageMatches(db, matches);
  console.log(`\nApplied image_url to ${applied} venue(s).`);
  if (failed.length) console.log(`${failed.length} failed:`, failed);
}
