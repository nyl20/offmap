import 'dotenv/config';
import fs from 'node:fs';
import { getDb } from '../db/supabase.js';
import { enrichBareVenues } from '../db/venue-bare-enrich.js';

// Fills in displayed places that have nothing but a name and a pin (almost
// all OSM shops/galleries from local-spots.js) from Mapbox Search Box, and
// hides the ones that turn out not to be places. See db/venue-bare-enrich.js.
// The runner does 100 per scrape; this is for the backfill and spot checks.
//
//   npm run enrich-bare-venues                       # dry run over every unchecked bare place
//   npm run enrich-bare-venues -- --ids 6153         # just these (dry run)
//   npm run enrich-bare-venues -- --commit           # write
//   npm run enrich-bare-venues -- --all              # include ones checked in the last 180 days
//   npm run enrich-bare-venues -- --out report.json  # also save the per-venue report

const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const commit = args.includes('--commit');
const ids = (flag('--ids') ?? '').split(',').map(Number).filter(Boolean);
const out = flag('--out');

if (!process.env.MAPBOX_TOKEN) { console.error('MAPBOX_TOKEN is not set'); process.exit(1); }

const db = getDb();
console.log(commit ? 'Writing changes…\n' : 'Dry run — nothing will be written.\n');
const report = await enrichBareVenues(db, { limit: 10_000, ids, all: args.includes('--all'), commit, log: console.log });

const matched = report.filter(r => r.how);
const count = key => report.filter(r => r.update[key]).length;
console.log(`\nChecked ${report.length}. Matched ${matched.length} (by name ${matched.filter(r => r.how === 'name').length}, by address ${matched.filter(r => r.how === 'address').length}).`);
console.log(`Website ${count('website_url')}, phone ${count('phone')}, hours ${count('venue_opening_hours')}, renamed ${count('name')}, hidden ${report.filter(r => r.hide).length}.`);
const unmatched = report.filter(r => !r.how && !r.hide);
console.log(`\nNo Mapbox match, left as is (${unmatched.length}):`);
for (const r of unmatched) console.log(`  [${r.id}] ${r.name} — ${r.address} [${r.sub}] ${r.market}`);
if (out) fs.writeFileSync(out, JSON.stringify(report, null, 1));
if (!commit) console.log('\nDry run — nothing written. Re-run with --commit to apply.');
else {
  const { data, error } = await db.rpc('recompute_venue_can_display');
  if (error) throw new Error(`recompute_venue_can_display: ${error.message}`);
  console.log(`\nrecompute_venue_can_display refreshed ${data} venue(s).`);
}
