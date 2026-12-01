import { validateImageUrl } from '../scrapers/utils.js';

const PAGE_SIZE = 1000;

// Mirrors fetchAllVenues() in venue-quality.js — PostgREST doesn't guarantee
// row order across separate .range() calls without an explicit .order(),
// so paginating without one can silently skip or repeat rows once the
// table exceeds PAGE_SIZE.
async function fetchAllWithImage(db, table, columns) {
  const rows = [];
  let from = 0;
  while (true) {
    const { data, error } = await db
      .from(table)
      .select(columns)
      .not('image_url', 'is', null)
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`${table} lookup failed: ${error.message}`);
    rows.push(...data);
    if (data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return rows;
}

// upsert_venue's `coalesce(venues.image_url, excluded.image_url)` and
// insert_event's `on conflict (source_url) do nothing` both mean a bad
// image_url already stored is never overwritten by a later re-scrape, even
// once runner.js/enrichVenue.js stop producing new bad ones going forward
// (see validateImageUrl there). This is the one-off pass that re-checks
// what's already in the DB and clears what fails — report-only unless the
// caller explicitly clears.
async function findBadImages(db, table, columns) {
  const rows = await fetchAllWithImage(db, table, columns);
  const bad = [];
  for (const row of rows) {
    const validated = await validateImageUrl(row.image_url);
    if (!validated) bad.push(row);
  }
  return bad;
}

export async function findBadVenueImages(db) {
  return findBadImages(db, 'venues', 'id, name, image_url');
}

export async function findBadEventImages(db) {
  return findBadImages(db, 'events', 'id, title, image_url');
}

// Mirrors deleteVenues() in purge-service-trade-venues.js — per-id so one
// bad id can't fail the whole batch.
async function clearImageUrls(db, table, ids) {
  const results = { cleared: 0, failed: [] };
  for (const id of ids) {
    const { error } = await db.from(table).update({ image_url: null }).eq('id', id);
    if (error) results.failed.push({ id, message: error.message });
    else results.cleared++;
  }
  return results;
}

export async function clearVenueImageUrls(db, ids) {
  return clearImageUrls(db, 'venues', ids);
}

export async function clearEventImageUrls(db, ids) {
  return clearImageUrls(db, 'events', ids);
}
