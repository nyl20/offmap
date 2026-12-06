import 'dotenv/config';
import { backfillCategories } from '../db/backfill-categories.js';

// Dry run by default. Flags:
//   --commit       actually write changes
//   --events-only  skip the venue rebuild (venue pass needs categories_locked)
//   --only-empty   only fill events that currently have no categories
const args = process.argv.slice(2);
const summary = await backfillCategories({
  commit:     args.includes('--commit'),
  eventsOnly: args.includes('--events-only'),
  onlyEmpty:  args.includes('--only-empty'),
});
console.log('Backfill complete:', summary);
