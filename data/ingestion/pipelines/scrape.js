import 'dotenv/config';
import { runScrapers } from './runner.js';

const args        = process.argv.slice(2);
const skipGeocode = args.includes('--skip-geocode');
const market      = args.find(a => a.startsWith('--market='))?.split('=')[1] ?? null;
const only        = args.filter(a => !a.startsWith('--'));
const totals      = await runScrapers({ ...(only.length ? { only } : {}), skipGeocode, market });

console.log(`\nDone — inserted: ${totals.inserted}, skipped: ${totals.skipped}, errors: ${totals.errors}`);
// Explicit exit: a scraper fetch abandoned by runner.js's fetch timeout can
// still hold an open socket, which would otherwise keep this process (and
// the next day's launchd run) waiting on it forever.
process.exit(0);
