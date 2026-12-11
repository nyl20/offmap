import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDb } from '../db/supabase.js';
import { planVenueKindCategories, applyVenueKindCategories } from '../db/venue-kind-categories.js';
import { recomputeVenueDisplay } from '../db/reclassify-venues.js';

// Venue categories from what kind of place it is (scrapers/venue-kind.js).
// The runner applies this at every scrape's tail. This CLI exists for
// reviewing and backfilling.
//
//   npm run apply-venue-kinds                 # dry run: report only
//   npm run apply-venue-kinds -- --commit     # apply; writes a before-snapshot
//   npm run apply-venue-kinds -- --revert data/venue-kinds-<ts>.json
const args = process.argv.slice(2);
const flag = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const db = getDb();
const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');

if (flag('--revert')) {
  const snap = JSON.parse(fs.readFileSync(flag('--revert'), 'utf8'));
  for (const s of snap) {
    const { error } = await db.from('venues')
      .update({ categories: s.categories, sub_categories: s.sub_categories, primary_category: s.primary_category })
      .eq('id', s.id);
    if (error) throw new Error(`venue ${s.id}: ${error.message}`);
  }
  await recomputeVenueDisplay(db);
  console.log(`reverted ${snap.length} venue(s)`);
  process.exit(0);
}

const plan = await planVenueKindCategories(db);
const byRule = {};
for (const p of plan) (byRule[p.rule] ??= []).push(p);
for (const [rule, ps] of Object.entries(byRule)) {
  console.log(`\n=== ${rule} (${ps.length})`);
  for (const p of ps) console.log(`  ${p.id} ${p.name} | ${p.before.categories.join(', ')} → ${p.categories.join(', ')}`);
}
console.log(`\n${plan.length} venue(s) would change`);

if (args.includes('--commit') && plan.length) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const snapPath = path.join(DATA_DIR, `venue-kinds-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(snapPath, JSON.stringify(plan.map(p => ({
    id: p.id, categories: p.before.categories, sub_categories: p.before.sub_categories, primary_category: p.before.primary_category,
  }))));
  const n = await applyVenueKindCategories(db, plan);
  await recomputeVenueDisplay(db);
  console.log(`applied ${n}; undo: npm run apply-venue-kinds -- --revert ${snapPath}`);
}
