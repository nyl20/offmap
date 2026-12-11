import { venueKindCorrection } from '../scrapers/venue-kind.js';
import { CATEGORIES } from '../scrapers/classify.js';

// Applies scrapers/venue-kind.js to every venue whose categories aren't
// locked: parks → Outdoors & Nature only, nightclubs lose stray Talks/
// Community, shops called "...Gallery" lose Visual Arts & Museums,
// performing-arts halls and craft studios move out of Visual Arts.
//
// Not locked on purpose: venue_category_changes only accepts
// llm/manual/revert sources, and a rule should keep re-applying. Event-only
// venues still union each new event's categories in upsert_venue, and this
// pass (runner tail, after classifyVenuePoiTypes) strips them again. Writes
// only rows that change, so a steady-state run writes nothing.

const PAGE = 1000;
const COLS = 'id, name, categories, sub_categories, primary_category, poi_categories, exhibition_series_count, categories_locked';

// Same canonical order the app uses when primary_category is null.
const ORDER = ['Visual Arts & Museums', 'Shopping', 'Music', 'Nightlife', 'Arts & Crafts', 'Arts & Performance',
  'Outdoors & Nature', 'Community & Culture', 'Talks & Education', 'Wellness', 'Fashion'];

export async function planVenueKindCategories(db, { ids } = {}) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    let q = db.from('venues').select(COLS).eq('categories_locked', false).order('id').range(from, from + PAGE - 1);
    if (ids?.length) q = q.in('id', ids);
    const { data, error } = await q;
    if (error) throw new Error(`venue-kind fetch failed: ${error.message}`);
    rows.push(...data);
    if (data.length < PAGE) break;
  }
  const plan = [];
  for (const v of rows) {
    const fix = venueKindCorrection(v);
    if (!fix) continue;
    if (fix.categories.some(c => !CATEGORIES.includes(c))) throw new Error(`venue ${v.id}: bad category from rule ${fix.rule}`);
    const primary = v.primary_category && fix.categories.includes(v.primary_category)
      ? v.primary_category
      : (v.primary_category ? ORDER.find(c => fix.categories.includes(c)) : null);
    plan.push({ id: v.id, name: v.name, rule: fix.rule, before: v, categories: fix.categories, sub_categories: fix.sub_categories, primary_category: primary });
  }
  return plan;
}

export async function applyVenueKindCategories(db, plan) {
  let changed = 0;
  for (const p of plan) {
    const { error } = await db.from('venues')
      .update({ categories: p.categories, sub_categories: p.sub_categories, primary_category: p.primary_category })
      .eq('id', p.id).eq('categories_locked', false);
    if (error) throw new Error(`venue ${p.id}: ${error.message}`);
    changed++;
  }
  return changed;
}

/** Runner-tail entry point: plan + apply, returns counts per rule. */
export async function enforceVenueKindCategories(db) {
  const plan = await planVenueKindCategories(db);
  await applyVenueKindCategories(db, plan);
  const byRule = {};
  for (const p of plan) byRule[p.rule] = (byRule[p.rule] ?? 0) + 1;
  return { changed: plan.length, byRule };
}
