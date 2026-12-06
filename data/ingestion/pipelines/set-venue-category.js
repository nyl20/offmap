import 'dotenv/config';
import { getDb } from '../db/supabase.js';
import { applyVenueCategories, hasProvenanceColumns, recomputeVenueDisplay } from '../db/reclassify-venues.js';

// One-command manual recategorization that stays fixed: writes the
// categories, locks them (so scrapers / merges / backfills can't undo it),
// and logs the change to venue_category_changes.
//
//   npm run set-venue-category -- --id 4030 --categories "Shopping,Fashion" [--primary Shopping] [--sub "Vintage"] [--name "SEED Brklyn"] [--note "boutique, not a gallery"]
const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const list = s => (s ?? '').split(',').map(x => x.trim()).filter(Boolean);

const id = Number(flag('--id'));
const categories = list(flag('--categories'));
if (!id || !flag('--categories')) {
  console.error('Usage: --id <venue id> --categories "Cat A,Cat B" [--primary "Cat A"] [--sub "X,Y"] [--name "New name"] [--note "why"]');
  process.exit(1);
}

const db = getDb();
if (!(await hasProvenanceColumns(db))) throw new Error('Apply supabase/migrations/20261202020000_add_venue_category_provenance.sql first.');

const runId = `manual-${new Date().toISOString().replace(/[:.]/g, '-')}`;
await applyVenueCategories(db, {
  id, categories,
  sub_categories: list(flag('--sub')),
  primary_category: flag('--primary') ?? categories[0] ?? null,
  name: flag('--name'),
  source: 'manual', runId, reason: flag('--note'),
});
await recomputeVenueDisplay(db);

const { data } = await db.from('venues')
  .select('id, name, categories, sub_categories, primary_category, categories_locked, can_display').eq('id', id).single();
console.log(data, `\nundo: npm run reclassify-venues -- --revert ${runId}`);
