import 'dotenv/config';
import { getDb } from '../db/supabase.js';
import { findBadVenueImages, findBadEventImages, clearVenueImageUrls, clearEventImageUrls } from '../db/clean-images.js';

// Dry-run by default — pass --apply to actually null out the flagged
// image_url values. Probing every candidate's real dimensions is a network
// call per row, so this can take a while on a large table; that's expected.
const apply = process.argv.includes('--apply');

const db = getDb();

console.log('Checking venue images (this probes each image_url over the network — may take a while)…');
const badVenues = await findBadVenueImages(db);
console.log(`\n=== Venues with a rejected image (logo/icon/nav graphic or too small): ${badVenues.length} ===`);
badVenues.forEach(v => console.log(`  [${v.id}] ${v.name} — ${v.image_url}`));

console.log('\nChecking event images…');
const badEvents = await findBadEventImages(db);
console.log(`\n=== Events with a rejected image: ${badEvents.length} ===`);
badEvents.forEach(e => console.log(`  [${e.id}] ${e.title} — ${e.image_url}`));

if (!apply) {
  console.log('\nDry run only — re-run with --apply to clear these image_url values.');
} else {
  if (badVenues.length) {
    const { cleared, failed } = await clearVenueImageUrls(db, badVenues.map(v => v.id));
    console.log(`\nCleared image_url on ${cleared} venue(s).`);
    if (failed.length) console.log(`${failed.length} failed:`, failed);
  }
  if (badEvents.length) {
    const { cleared, failed } = await clearEventImageUrls(db, badEvents.map(e => e.id));
    console.log(`Cleared image_url on ${cleared} event(s).`);
    if (failed.length) console.log(`${failed.length} failed:`, failed);
  }
}
