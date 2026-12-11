import { normalizeText, buildSearchText, splitUSAddress, normalizeTags, normalizeEventTimes } from '../scrapers/utils.js';
import { classify } from '../scrapers/classify.js';
import { DEFAULT_MARKET_SLUG, getMarket, inBbox } from '../config/markets.js';
import { isBlockedWebsite } from './blocked-websites.js';

function parseBool(val) {
  return ['true', '1', 'yes', 'free'].includes(String(val ?? '').toLowerCase().trim());
}

// upsertVenue and insertEvent classify the same row independently by
// default — callers that invoke both for one row (runner.js, csv-intake.js)
// should compute this once and pass it to both to avoid running the
// classify() regex scan twice per row.
//
// `row.classify_skip_description` lets a scraper whose categories are fully
// determined by structured data (residentadvisor.js: always Music, plus a
// Nightlife hint) keep its prose description for display/search without
// that prose tripping the keyword RULES — RA write-ups say things like "he'll
// play all night" (→ Theater) and venue names like "Bossa Nova Civic Club"
// (→ Civic).
export function classifyRow(row) {
  return classify({
    title: row.title,
    description: row.classify_skip_description ? null : row.description,
    category: row.category,
    tags: normalizeTags(row.tags),
    venue_name: row.venue_name,
    subCategoryHint: row.sub_category_hint,
    categoryHints: row.category_hints,
    fallbackCategoryHints: row.fallback_category_hints,
    // No title = a venue listing (local-spots, museums), not an event.
    venueOnly: row.title == null || String(row.title).trim() === '',
  });
}

// Upserts a venue via the `upsert_venue` RPC (see offmap/supabase/migrations),
// which does the PostGIS point construction and COALESCE-based progressive
// enrichment (never overwrite an already-set value) in one round trip.
const isRoundedToHundredths = x => Math.abs(x * 100 - Math.round(x * 100)) < 1e-6;

// venue_aliases (20261219000000_add_venue_aliases.sql): a (name, address) a
// source uses for a venue that was merged into another row. Without it the
// next scrape recreates the merged-away row under its old name. Keys match
// upsert_venue's ON CONFLICT normalization. Loaded once per process; a
// missing table (migration not applied yet) just means no aliases.
const aliasKey = (name, address) =>
  `${String(name ?? '').trim().toLowerCase()}\u0000${String(address ?? '').trim().replace(/\s+/g, ' ').toLowerCase()}`;
let venueAliasesPromise = null;

async function loadVenueAliases(db) {
  const byKey = new Map();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('venue_aliases')
      .select('name_key, address_key, venue:venue_id(name, address)')
      .order('name_key').order('address_key').range(from, from + 999);
    if (error) {
      if (!/venue_aliases/.test(error.message)) throw new Error(`venue_aliases lookup failed: ${error.message}`);
      console.warn('venue_aliases missing — apply 20261219000000_add_venue_aliases.sql');
      return byKey;
    }
    for (const a of data) if (a.venue) byKey.set(`${a.name_key}\u0000${a.address_key}`, a.venue);
    if (data.length < 1000) return byKey;
  }
}

export async function resolveVenueAlias(db, name, address) {
  venueAliasesPromise ??= loadVenueAliases(db);
  return (await venueAliasesPromise).get(aliasKey(name, address)) ?? null;
}

export async function upsertVenue(db, row, classification) {
  const alias = await resolveVenueAlias(db, row.venue_name, row.venue_address);
  if (alias) row = { ...row, venue_name: alias.name, venue_address: alias.address, venue_address_line: null };
  const { venue_name: name, venue_address: address, venue_lat: lat, venue_lng: lng, source_name } = row;

  // Defaults to 'nyc' for every scraper that doesn't set row.market — i.e.
  // every existing NYC-only scraper, unchanged. Only sources that explicitly
  // tag their rows (e.g. genericurl, via event_sources.market) produce
  // anything else.
  const market = row.market ?? DEFAULT_MARKET_SLUG;
  const marketConfig = getMarket(market);
  if (!marketConfig) throw new Error(`upsertVenue: unknown market "${market}"`);

  // Use scraper-supplied address parts when given, otherwise best-effort split
  const split = splitUSAddress(address);
  const addressLine = row.venue_address_line ?? split.line;
  const city         = row.venue_city         ?? split.city;
  const region       = row.venue_region       ?? split.region;
  const postal       = row.venue_postal       ?? split.postal;
  const country      = row.venue_country      ?? split.country ?? 'US';
  const normalizedName = normalizeText(name);
  const openingHours   = row.venue_opening_hours ?? null;

  // Classified from whatever's on the row — venue-only scrapers (museums.js)
  // only supply venue_name, while event-sourced rows also carry
  // title/description/category/tags, giving a much richer signal. Either
  // way this is the only place venue categorization happens — see
  // classify.js. Progressive: upsert_venue unions these into any categories
  // already stored, so a venue's categories grow as more events tag it.
  // Callers that also call insertEvent for this row should pass a
  // precomputed classification (via classifyRow) to avoid classifying twice.
  const { categories, subCategories } = classification ?? classifyRow(row);

  // Write pre-geocoded coords directly — saves Mapbox API calls.
  // Treat scraper-supplied coordinates as fully trusted (confidence 1.0).
  // …except coordinates rounded to 2 decimals or fewer (~1 km): Resident
  // Advisor sends these for some venues (eight Detroit venues arrived at
  // 42.00,-83.00, in Lake Erie). Treated as missing, so geocode-pending
  // places the venue from its street address instead.
  const hasCoords = lat != null && lng != null && inBbox(lat, lng, marketConfig.coreBbox)
    && !(isRoundedToHundredths(lat) && isRoundedToHundredths(lng));

  const params = {
    p_name: name,
    p_address: address,
    p_address_line: addressLine,
    p_city: city,
    p_region: region,
    p_postal_code: postal,
    p_country: country,
    p_normalized_venue_name: normalizedName,
    p_venue_opening_hours: openingHours,
    p_categories: categories,
    p_sub_categories: subCategories,
    p_lat: hasCoords ? lat : null,
    p_lng: hasCoords ? lng : null,
    p_geocode_provider: hasCoords ? source_name : null,
    p_geocode_confidence: hasCoords ? 1.0 : null,
    p_submitted_by_user_id: row.submitted_by_user_id ?? null,
    // Lapsed domains now serving spam are never re-attached (db/blocked-websites.js).
    p_website_url: row.venue_website_url && !(await isBlockedWebsite(row.venue_website_url, db)) ? row.venue_website_url : null,
    p_image_url: row.venue_image_url ?? null,
    p_description: row.venue_description ?? null,
    p_market: market,
  };

  // Event rows (anything with a title — venue-only scrapers, seed-sources
  // and the SQLite migration never set one) classify from the EVENT's text
  // and source labels. upsert_venue won't union those into a venue a
  // venue-level source already categorized (curated / venue_scraper): a
  // NYC Parks "Nature" program inside the Queens Museum made the museum
  // Outdoors & Nature. See 20261217000000_venue_categories_not_from_events.sql.
  const fromEvent = row.title != null && String(row.title).trim() !== '';
  let { data, error } = upsertVenueAcceptsFromEvent
    ? await db.rpc('upsert_venue', { ...params, p_categories_from_event: fromEvent })
    : await db.rpc('upsert_venue', params);
  // PGRST202 = no function with these named args: the migration hasn't
  // been applied yet. Fall back to the old signature for the rest of the run.
  if (error?.code === 'PGRST202' && upsertVenueAcceptsFromEvent) {
    upsertVenueAcceptsFromEvent = false;
    console.warn('upsert_venue has no p_categories_from_event yet — apply 20261217000000_venue_categories_not_from_events.sql');
    ({ data, error } = await db.rpc('upsert_venue', params));
  }

  if (error) throw new Error(`upsert_venue failed: ${error.message}`);
  return data;
}
let upsertVenueAcceptsFromEvent = true;

// Inserts an event via the `insert_event` RPC, which does the INSERT ...
// ON CONFLICT (source_url) DO NOTHING and the last_verified_at refresh in one
// round trip. Returns true if a new row was inserted, false if it was a
// duplicate source_url.
export async function insertEvent(db, venueId, row, fetchedAt, classification) {
  const marketConfig = getMarket(row.market ?? DEFAULT_MARKET_SLUG);
  if (!marketConfig) throw new Error(`insertEvent: unknown market "${row.market}"`);

  // Naive local timestamps → explicit UTC (see normalizeEventTimes in
  // scrapers/utils.js). Covers every path into insert_event — runner, CSV
  // intake, TikTok import confirm — not just the scrapers.
  normalizeEventTimes(row, marketConfig.timezone);

  const tagList = normalizeTags(row.tags);

  const normalizedTitle = normalizeText(row.title);
  const searchText = buildSearchText(row.title, row.description, row.venue_name, tagList, row.category);
  const { categories, subCategories } = classification ?? classifyRow(row);

  // ticket_url / image_source_url fall back to source_url when the scraper
  // doesn't distinguish a separate link — for most sources the event's own
  // page IS the ticket page / image context.
  const ticketUrl      = row.ticket_url ?? row.source_url;
  const imageSourceUrl = row.image_source_url ?? (row.image_url ? row.source_url : null);

  const { data, error } = await db.rpc('insert_event', {
    p_venue_id:          venueId,
    p_external_id:       row.external_id ?? null,
    p_title:             row.title?.trim(),
    p_normalized_title:  normalizedTitle,
    p_description:       row.description?.trim() ?? null,
    p_category:          row.category ?? null,
    p_tags:              tagList,
    p_categories:        categories,
    p_sub_categories:    subCategories,
    p_search_text:       searchText,
    p_start_time:        row.start_time,
    p_end_time:          row.end_time ?? null,
    p_timezone:          row.timezone ?? marketConfig.timezone,
    p_recurrence_rule:   row.recurrence_rule ?? null,
    p_price_text:        row.price_text ?? null,
    p_is_free:           parseBool(row.is_free),
    p_age_restriction:   row.age_restriction ?? null,
    p_ticket_url:        ticketUrl,
    p_organizer_name:    row.organizer_name ?? null,
    p_image_url:         row.image_url ?? null,
    p_image_source_url:  imageSourceUrl,
    p_image_credit:      row.image_credit ?? null,
    p_image_license:     row.image_license ?? null,
    p_source_url:        row.source_url,
    p_source_name:       row.source_name,
    p_fetched_at:        fetchedAt,
    p_review_status:     row.review_status ?? 'candidate',
    p_confidence_score:  row.confidence_score ?? null,
    p_notes:             row.notes ?? null,
    p_submitted_by_user_id: row.submitted_by_user_id ?? null,
    // Only sent for exhibitions: insert_event's p_event_kind defaults to
    // 'event', and leaving it out keeps every other scraper working against
    // a database that predates 20261203000000_add_exhibitions.sql.
    ...(row.event_kind && row.event_kind !== 'event' ? { p_event_kind: row.event_kind } : {}),
  });

  if (error) throw new Error(`insert_event failed: ${error.message}`);
  return data;
}

export async function purgePastEvents(db) {
  const { data, error } = await db.rpc('purge_past_events');
  if (error) throw new Error(`purge_past_events failed: ${error.message}`);
  return data;
}

export async function recomputeCanDisplay(db) {
  const { data, error } = await db.rpc('recompute_can_display');
  if (error) throw new Error(`recompute_can_display failed: ${error.message}`);
  return data;
}

export async function recomputeDuplicateGroups(db) {
  const { data, error } = await db.rpc('recompute_duplicate_groups');
  if (error) throw new Error(`recompute_duplicate_groups failed: ${error.message}`);
  return { groupCount: data.group_count, eventCount: data.event_count };
}

export async function recomputeCompletenessScores(db) {
  const { data, error } = await db.rpc('recompute_completeness_scores');
  if (error) throw new Error(`recompute_completeness_scores failed: ${error.message}`);
  return data;
}

export async function recomputeVenueCompletenessScores(db) {
  const { data, error } = await db.rpc('recompute_venue_completeness_scores');
  if (error) throw new Error(`recompute_venue_completeness_scores failed: ${error.message}`);
  return data;
}

export async function mergeDuplicateVenues(db) {
  const { data, error } = await db.rpc('merge_duplicate_venues');
  if (error) throw new Error(`merge_duplicate_venues failed: ${error.message}`);
  return { groupCount: data.group_count, mergedCount: data.merged_count };
}

export async function recomputeVenueCanDisplay(db) {
  const { data, error } = await db.rpc('recompute_venue_can_display');
  if (error) throw new Error(`recompute_venue_can_display failed: ${error.message}`);
  return data;
}

// Promotes venues to is_permanent=true once they've accumulated enough real
// event history (see supabase/migrations_archive/20261006000000_add_dynamic_venue_permanence.sql).
// is_permanent now only means "its events may display and the row isn't
// purged". Whether it's also a Place on the map is is_host_only's job: an
// evidence-promoted venue stays host-only until it has hosted varied
// programming (migration 20261213000000_venue_series_evidence.sql).
// Must run before recomputeVenueHostOnly (which reads permanence_source) and
// recomputeVenueCanDisplay (which reads is_permanent).
export async function recomputeVenuePermanence(db) {
  const { data, error } = await db.rpc('recompute_venue_permanence');
  if (error) throw new Error(`recompute_venue_permanence failed: ${error.message}`);
  return data;
}

// Refreshes venues.live_event_count (displayable events on now or
// upcoming), which the web app uses for "N more here" links on event cards.
// pg_cron also runs this every 15 minutes; calling it at the end of a scrape
// makes new events count straight away. Returns null when the migration
// hasn't been applied yet, so a run before then just warns.
export async function refreshVenueLiveEventCounts(db) {
  const { data, error } = await db.rpc('refresh_venue_live_event_counts');
  if (error) {
    if (/refresh_venue_live_event_counts/.test(error.message) && /(does not exist|could not find)/i.test(error.message)) {
      console.warn('[funnel] refresh_venue_live_event_counts missing — apply supabase/migrations/20261213000000_venue_series_evidence.sql');
      return null;
    }
    throw new Error(`refresh_venue_live_event_counts failed: ${error.message}`);
  }
  return data;
}

// Flags venues that host events but aren't destinations (libraries, rec
// centers, generic rooms, areas, bare addresses) as is_host_only, so the
// app keeps showing their events but stops listing them as places. The name
// rule lives in SQL (venue_host_only_name_match, migration
// 20261212000000_add_venue_host_only.sql); human-locked rows are skipped.
// Returns the number of venues whose flag changed, or null when the
// migration hasn't been applied yet (so a run before the user applies it
// just warns instead of failing).
export async function recomputeVenueHostOnly(db) {
  const { data, error } = await db.rpc('recompute_venue_host_only', { p_dry_run: false });
  if (error) {
    if (/recompute_venue_host_only/.test(error.message) && /(does not exist|could not find)/i.test(error.message)) {
      console.warn('[funnel] recompute_venue_host_only missing — apply supabase/migrations/20261212000000_add_venue_host_only.sql');
      return null;
    }
    throw new Error(`recompute_venue_host_only failed: ${error.message}`);
  }
  return data?.length ?? 0;
}

// Deletes non-permanent venues with zero remaining events — the cleanup
// side of dynamic permanence: a one-off event's venue disappears once that
// event is gone (purged by purgePastEvents), rather than lingering forever.
export async function purgeOrphanedTemporaryVenues(db) {
  const { data, error } = await db.rpc('purge_orphaned_temporary_venues');
  if (error) throw new Error(`purge_orphaned_temporary_venues failed: ${error.message}`);
  return data;
}

export async function mergeCrossNameDuplicateVenues(db) {
  const { data, error } = await db.rpc('merge_cross_name_duplicate_venues');
  if (error) throw new Error(`merge_cross_name_duplicate_venues failed: ${error.message}`);
  return { mergedCount: data.merged_count };
}

export async function queueLowConfidenceVenueDuplicates(db) {
  const { data, error } = await db.rpc('queue_low_confidence_venue_duplicates');
  if (error) throw new Error(`queue_low_confidence_venue_duplicates failed: ${error.message}`);
  return data;
}
