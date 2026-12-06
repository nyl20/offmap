import 'dotenv/config';
import { getDb } from '../db/supabase.js';
import { classifyUncategorizedEvents, MIN_CONFIDENCE } from '../db/classify-uncategorized-events.js';

// Dry run by default; --commit writes. --limit N caps the candidate count.
const args = process.argv.slice(2);
const commit = args.includes('--commit');
const limitIdx = args.indexOf('--limit');
const limit = limitIdx >= 0 ? Number(args[limitIdx + 1]) : null;

const { candidates, proposals, updated } = await classifyUncategorizedEvents(getDb(), { commit, limit });
console.log(`${candidates} uncategorized upcoming events; ${proposals.filter(p => p.accepted).length} categorized at confidence ≥ ${MIN_CONFIDENCE}`);
for (const p of proposals) {
  console.log(`  ${p.accepted ? '✓' : '·'} [${p.id}] ${p.source_name} | ${p.title.slice(0, 60)} → [${p.categories.join(', ')}] ${p.sub_categories.join(', ')} (${p.confidence})`);
}
console.log(commit ? `Updated ${updated} events.` : 'Dry run — nothing written. Re-run with --commit to apply.');
