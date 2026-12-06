import { getDb } from './supabase.js';
import { classify } from '../scrapers/classify.js';
import { normalizeTags } from '../scrapers/utils.js';

const PAGE_SIZE = 1000;
const UPDATE_CONCURRENCY = 25;

async function fetchAllRows(db, table, select) {
  const rows = [];
  let from = 0;
  while (true) {
    // .order('id') is required for correctness — without an explicit stable
    // sort, PostgREST doesn't guarantee row order is consistent across
    // separate .range() calls, so pagination can silently skip/repeat rows
    // once the table exceeds PAGE_SIZE (found in production in the very
    // similar pagination loop in db/purge-service-trade-venues.js).
    const { data, error } = await db.from(table).select(select).order('id', { ascending: true }).range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`fetching ${table} failed: ${error.message}`);
    rows.push(...data);
    if (data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return rows;
}

// PostgREST .upsert() isn't usable here — events/venues both have several
// NOT NULL columns with no default (title, start_time, source_url, ...) and
// Postgres validates those on the INSERT branch of ON CONFLICT DO UPDATE
// before it ever checks for a conflict. Per-row .update() only touches the
// named columns, so it's the safe partial-write primitive.
async function updateRows(db, table, rows) {
  for (let i = 0; i < rows.length; i += UPDATE_CONCURRENCY) {
    const batch = rows.slice(i, i + UPDATE_CONCURRENCY);
    const results = await Promise.all(batch.map(({ id, categories, sub_categories }) =>
      db.from(table).update({ categories, sub_categories }).eq('id', id)
    ));
    const failed = results.find(r => r.error);
    if (failed) throw new Error(`updating ${table} failed: ${failed.error.message}`);
  }
}

const sameSet = (a, b) => {
  const A = new Set(a ?? []), B = new Set(b ?? []);
  return A.size === B.size && [...A].every(x => B.has(x));
};

/**
 * Re-runs classify() over stored event fields (and, unless eventsOnly,
 * rebuilds venue categories from name + all their events — the same
 * accumulation upsert_venue performs live).
 *
 * DRY RUN unless `commit: true`. The venue pass used to run unconditionally
 * and overwrite every venue, which silently wiped hand-made fixes (e.g.
 * 20261120010000_cleanup_craft_shop_miscategorization.sql). It now:
 *   - only writes rows whose categories actually change;
 *   - never touches a venue with categories_locked = true (set by a human via
 *     pipelines/set-venue-category.js or by the reviewed LLM pass in
 *     pipelines/reclassify-venues.js);
 *   - refuses to run the venue pass at all if that lock column doesn't exist
 *     yet, rather than risk overwriting reviewed rows.
 *
 * `onlyEmpty` limits the event pass to events that currently have no
 * categories — the safe way to pick up classifier improvements (e.g. the
 * MUSIC_GENRE_ALIASES fix for Resident Advisor rows) without reshuffling
 * every already-categorized event.
 */
export async function backfillCategories({ commit = false, eventsOnly = false, onlyEmpty = false } = {}) {
  const db = getDb();

  let venues = [];
  if (!eventsOnly) {
    console.log('[backfill] fetching venues…');
    try {
      venues = await fetchAllRows(db, 'venues', 'id, name, categories, sub_categories, categories_locked');
    } catch (err) {
      throw new Error(`${err.message}\n  The venue pass requires the categories_locked column (supabase/migrations/*_add_venue_category_provenance.sql). Apply it, or pass --events-only.`);
    }
    console.log(`[backfill] ${venues.length} venues fetched (${venues.filter(v => v.categories_locked).length} locked, skipped)`);
  }

  console.log('[backfill] fetching events…');
  const events = await fetchAllRows(db, 'events', 'id, venue_id, title, description, category, tags, categories, sub_categories, source_name, venues(name)');
  console.log(`[backfill] ${events.length} events fetched`);

  const venueAcc = new Map(venues.filter(v => !v.categories_locked).map(v => {
    // Seed each venue's accumulator with its own name — the only signal
    // venue-only scrapers (museums.js) ever supply.
    const { categories, subCategories } = classify({ venue_name: v.name });
    return [v.id, { categories: new Set(categories), subCategories: new Set(subCategories) }];
  }));

  const eventUpdates = [];
  for (const event of events) {
    const result = classify({
      title: event.title,
      description: event.description,
      category: event.category,
      tags: normalizeTags(event.tags),
      venue_name: event.venues?.name,
    });

    const acc = venueAcc.get(event.venue_id);
    if (acc) {
      result.categories.forEach(c => acc.categories.add(c));
      result.subCategories.forEach(s => acc.subCategories.add(s));
    }

    if (onlyEmpty && (event.categories?.length || !result.categories.length)) continue;
    if (sameSet(event.categories, result.categories) && sameSet(event.sub_categories, result.subCategories)) continue;
    eventUpdates.push({
      id: event.id, title: event.title, source_name: event.source_name,
      from: event.categories ?? [], categories: result.categories, sub_categories: result.subCategories,
    });
  }

  const venueUpdates = [];
  for (const v of venues) {
    const acc = venueAcc.get(v.id);
    if (!acc) continue; // locked
    const categories = [...acc.categories], sub_categories = [...acc.subCategories];
    if (sameSet(v.categories, categories) && sameSet(v.sub_categories, sub_categories)) continue;
    venueUpdates.push({ id: v.id, title: v.name, from: v.categories ?? [], categories, sub_categories });
  }

  const bySource = {};
  eventUpdates.forEach(e => { bySource[e.source_name] = (bySource[e.source_name] ?? 0) + 1; });
  console.log(`[backfill] ${eventUpdates.length} events would change`, bySource);
  eventUpdates.slice(0, 15).forEach(e => console.log(`  event [${e.id}] ${e.title.slice(0, 60)}: [${e.from.join(', ')}] → [${e.categories.join(', ')}]`));
  if (!eventsOnly) {
    console.log(`[backfill] ${venueUpdates.length} venues would change`);
    venueUpdates.slice(0, 15).forEach(v => console.log(`  venue [${v.id}] ${v.title}: [${v.from.join(', ')}] → [${v.categories.join(', ')}]`));
  }

  if (!commit) {
    console.log('[backfill] dry run — nothing written. Re-run with --commit to apply.');
    return { eventsUpdated: 0, venuesUpdated: 0, eventsPending: eventUpdates.length, venuesPending: venueUpdates.length };
  }

  await updateRows(db, 'events', eventUpdates);
  if (!eventsOnly) await updateRows(db, 'venues', venueUpdates);
  return { eventsUpdated: eventUpdates.length, venuesUpdated: eventsOnly ? 0 : venueUpdates.length };
}
