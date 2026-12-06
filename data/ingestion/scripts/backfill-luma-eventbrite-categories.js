// One-off (2026-12-01): give already-inserted Luma and Eventbrite events the
// categories/tags/description/price their scrapers now produce. insert_event
// is ON CONFLICT (source_url) DO NOTHING, so a re-scrape never updates rows
// that were inserted back when luma.js/eventbrite.js sent no category data.
//
//   node scripts/backfill-luma-eventbrite-categories.js           # dry run
//   node scripts/backfill-luma-eventbrite-categories.js --apply   # write
//
// Run `recompute_completeness_scores` afterwards (the next scrape run does).
import 'dotenv/config';
import { getDb } from '../db/supabase.js';
import { classifyRow } from '../db/funnel.js';
import { buildSearchText, normalizeTags } from '../scrapers/utils.js';
import { detailFields } from '../scrapers/luma.js';
import { enrichFromDestinationApi } from '../scrapers/eventbrite.js';

const APPLY = process.argv.includes('--apply');
const db = getDb();
const sleep = ms => new Promise(r => setTimeout(r, ms));

const { data: events, error } = await db
  .from('events')
  .select('id, venue_id, source_name, external_id, title, description, category, tags, categories, price_text, is_free, venues(name)')
  .in('source_name', ['Luma', 'Eventbrite'])
  .not('external_id', 'is', null);
if (error) throw error;

// Build a scraper-shaped row per event, then let each scraper's own
// enrichment fill in the new fields.
const rows = events.map(e => ({
  id: e.id, source_name: e.source_name, external_id: String(e.external_id),
  title: e.title, description: e.description, venue_name: e.venues?.name ?? null,
  category: e.category, tags: e.tags ?? [], price_text: e.price_text, is_free: e.is_free,
  _before: { categories: e.categories ?? [], tags: e.tags ?? [] },
}));

const luma = rows.filter(r => r.source_name === 'Luma');
for (const row of luma) {
  try {
    const res = await fetch(`https://api.lu.ma/event/get?event_api_id=${encodeURIComponent(row.external_id)}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36', Accept: 'application/json' },
    });
    if (res.ok) {
      const f = detailFields(await res.json());
      Object.assign(row, { ...f, description: f.description ?? row.description });
    } else console.warn(`[luma] ${row.external_id} → HTTP ${res.status}`);
  } catch (err) { console.warn(`[luma] ${row.external_id}: ${err.message}`); }
  await sleep(200);
}

const eb = rows.filter(r => r.source_name === 'Eventbrite');
for (let i = 0; i < eb.length; i += 40) {
  await enrichFromDestinationApi(eb.slice(i, i + 40));
  await sleep(500);
}

let changed = 0, gained = 0;
for (const row of rows) {
  const { categories, subCategories } = classifyRow(row);
  const tags = normalizeTags(row.tags);
  if (!row._before.categories.length && categories.length) gained++;
  const patch = {
    category: row.category ?? null,
    tags,
    categories,
    sub_categories: subCategories,
    description: row.description ?? null,
    search_text: buildSearchText(row.title, row.description, row.venue_name, tags, row.category),
    ...(row.price_text ? { price_text: row.price_text } : {}),
    ...(typeof row.is_free === 'boolean' ? { is_free: row.is_free } : {}),
  };
  const same = JSON.stringify(row._before.categories) === JSON.stringify(categories)
    && JSON.stringify(row._before.tags) === JSON.stringify(tags);
  if (same) continue;
  changed++;
  if (APPLY) {
    const { error: upErr } = await db.from('events').update(patch).eq('id', row.id);
    if (upErr) console.warn(`  update ${row.id} failed: ${upErr.message}`);
  }
}

// Venues: upsert_venue normally unions each event's categories into its
// venue at insert time, and the venue display gate requires at least one —
// updating events directly above bypasses that, leaving venues whose events
// gained categories still uncategorized (and hidden). Mirror upsert_venue:
// union only, never remove, and skip categories_locked venues.
const venueIds = [...new Set(events.map(e => e.venue_id).filter(Boolean))];
const eventCats = new Map();
for (const row of rows) {
  const { categories, subCategories } = classifyRow(row);
  const vid = events.find(e => e.id === row.id)?.venue_id;
  if (!vid) continue;
  const acc = eventCats.get(vid) ?? { c: new Set(), s: new Set() };
  categories.forEach(c => acc.c.add(c));
  subCategories.forEach(s => acc.s.add(s));
  eventCats.set(vid, acc);
}
let venuesChanged = 0;
for (let i = 0; i < venueIds.length; i += 200) {
  const { data: venues, error: vErr } = await db.from('venues')
    .select('id, categories, sub_categories, categories_locked')
    .in('id', venueIds.slice(i, i + 200));
  if (vErr) throw vErr;
  for (const v of venues) {
    if (v.categories_locked) continue;
    const acc = eventCats.get(v.id);
    if (!acc) continue;
    const cats = [...new Set([...(v.categories ?? []), ...acc.c])];
    const subs = [...new Set([...(v.sub_categories ?? []), ...acc.s])];
    if (cats.length === (v.categories ?? []).length && subs.length === (v.sub_categories ?? []).length) continue;
    venuesChanged++;
    if (APPLY) {
      const { error: uErr } = await db.from('venues').update({ categories: cats, sub_categories: subs }).eq('id', v.id);
      if (uErr) console.warn(`  venue ${v.id} update failed: ${uErr.message}`);
    }
  }
}
console.log(`${APPLY ? 'updated' : 'would update'} ${venuesChanged} venues' categories (union, unlocked only)`);

const summary = src => {
  const rs = rows.filter(r => r.source_name === src);
  const withCats = rs.filter(r => classifyRow(r).categories.length).length;
  const withTags = rs.filter(r => normalizeTags(r.tags).length).length;
  return `${src}: ${rs.length} events → categories ${withCats}, tags ${withTags}`;
};
console.log(summary('Luma'));
console.log(summary('Eventbrite'));
console.log(`${APPLY ? 'updated' : 'would update'} ${changed} events (${gained} gain a category they lacked)`);
process.exit(0);
