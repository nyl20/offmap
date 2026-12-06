import { isCanceledEvent, stripCanceledMarker, normalizeText } from '../scrapers/utils.js';

const PAGE_SIZE = 1000;

// The original, still-live listing a canceled copy replaces. NYC Parks
// republishes a canceled event under a new URL with "CANCELED: " in the
// title, so the original row (same source, same start, same title minus the
// marker) is left behind and keeps displaying as if it were happening.
//
// Must also match the venue: NYC Parks runs the same class ("Zumba", 7pm)
// at several parks at once, and only one of them may be canceled. Matched
// by venue_id when the canceled row is already stored (purge), else by
// normalized venue name (runner, before the row has a venue_id).
async function findTwins(db, { source_name, start_time, title, venue_id, venue_name, excludeIds = [] }) {
  const base = normalizeText(stripCanceledMarker(title));
  const venueKey = normalizeText(venue_name);
  if (!base || !source_name || !start_time || (!venue_id && !venueKey)) return [];
  const { data, error } = await db.from('events')
    .select('id, title, source_url, source_name, start_time, can_display, venue_id, venues(name)')
    // Organizer-owned events are managed by their organizer (and keep their
    // metrics) — never auto-deleted here. See 20261206000000_add_organizers.sql.
    .is('organizer_id', null)
    .eq('source_name', source_name)
    .eq('start_time', new Date(start_time).toISOString())
    .eq('normalized_title', base);
  if (error) throw new Error(`finding canceled twins failed: ${error.message}`);
  return data.filter(e =>
    !excludeIds.includes(e.id)
    && !isCanceledEvent(e.title, e.source_url)
    && (venue_id ? e.venue_id === venue_id : normalizeText(e.venues?.name) === venueKey));
}

/**
 * Called by pipelines/runner.js for each scraped row that isCanceledEvent()
 * rejected: removes any already-stored copy of the canceled listing itself
 * (same source_url — e.g. inserted before this filter existed) plus the
 * original listing it replaces. Every FK into events is ON DELETE CASCADE /
 * SET NULL, so a plain delete is safe.
 */
export async function removeCanceledEvent(db, row) {
  const { data: copies, error } = await db.from('events').select('id')
    .eq('source_url', row.source_url)
    .is('organizer_id', null);
  if (error) throw new Error(`finding canceled copy failed: ${error.message}`);
  const twins = await findTwins(db, {
    source_name: row.source_name, start_time: row.start_time, title: row.title, venue_name: row.venue_name,
  });
  const ids = [...(copies ?? []).map(e => e.id), ...twins.map(e => e.id)];
  if (!ids.length) return 0;
  const { error: delErr } = await db.from('events').delete().in('id', ids);
  if (delErr) throw new Error(`deleting canceled events failed: ${delErr.message}`);
  return ids.length;
}

/** Report for pipelines/purge-canceled-events.js: stored canceled rows + their live twins. No writes. */
export async function findCanceledEvents(db) {
  const all = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await db.from('events')
      .select('id, title, source_url, source_name, start_time, can_display, venue_id')
      .order('id', { ascending: true }).range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`fetching events failed: ${error.message}`);
    all.push(...data);
    if (data.length < PAGE_SIZE) break;
  }
  const canceled = all.filter(e => isCanceledEvent(e.title, e.source_url));
  const canceledIds = canceled.map(e => e.id);
  const twins = [];
  for (const e of canceled) {
    for (const t of await findTwins(db, { ...e, excludeIds: canceledIds })) {
      if (!twins.some(x => x.id === t.id)) twins.push({ ...t, canceledBy: e.id });
    }
  }
  return { canceled, twins };
}

export async function deleteEvents(db, ids) {
  const failed = [];
  let deleted = 0;
  for (const id of ids) {
    const { error } = await db.from('events').delete().eq('id', id);
    if (error) failed.push({ id, error: error.message });
    else deleted++;
  }
  return { deleted, failed };
}
