import { isIrrelevantVenueName, isParkMeetingPointName, isGenericRoomName } from '../scrapers/utils.js';

const PAGE_SIZE = 1000;

/**
 * Pages through the full venues table. Required — PostgREST doesn't
 * guarantee row order across separate .range() calls without an explicit
 * .order(), so paginating without one can silently skip or repeat rows once
 * the table exceeds PAGE_SIZE (see the same note in
 * purge-service-trade-venues.js, which hit this in production).
 */
async function fetchAllVenues(db, columns) {
  const rows = [];
  let from = 0;
  while (true) {
    const { data, error } = await db
      .from('venues')
      .select(columns)
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`lookup failed: ${error.message}`);
    rows.push(...data);
    if (data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return rows;
}

const BASE_COLUMNS = 'id, name, address, neighborhood, categories, sub_categories, is_permanent, geocode_provider, can_display';

/**
 * Venues matching the same structural patterns isIrrelevantVenueName()
 * blocks at ingestion time (street segments, parking lots, veterans posts,
 * playgrounds, virtual placeholders) — these already got past the gate
 * before it existed, or came in before this filter was added. Near-zero
 * false-positive risk; safe to bulk-delete after a glance at the list.
 */
export async function findIrrelevantNamedVenues(db) {
  const rows = await fetchAllVenues(db, BASE_COLUMNS);
  return rows.filter(v => isIrrelevantVenueName(v.name));
}

const VISITOR_CENTER_RE = /\bvis[ti]tors?('s)? cent(er|re)\b/i;

/**
 * Report-only — never auto-deleted. A "visitor center" can be a generic
 * park-entrance marker (junk) or a notable attraction in its own right
 * (e.g. a National Monument visitor center that's itself a museum) — the
 * name alone can't tell those apart, so this needs a human per-row call.
 */
export async function findVisitorCenterVenues(db) {
  const rows = await fetchAllVenues(db, BASE_COLUMNS);
  return rows.filter(v => VISITOR_CENTER_RE.test(v.name ?? ''));
}

const GENERIC_MUNICIPAL_RE = /\b(community cent(er|re)|rec(reation)? cent(er|re)|senior cent(er|re)|pool)\b/i;

/**
 * Report-only — never auto-deleted. Pools and community/rec/senior centers
 * are excluded from the hard-block list in isIrrelevantVenueName() on
 * purpose: "Union Pool" is a real live-music venue, and "NYC LGBT Community
 * Center" hosts real public programming. Reviewing by name + can_display
 * (already-visible rows are the ones worth looking at first) is safer than
 * a blanket keyword ban that would also block the next legitimately
 * interesting one of these from ever being ingested.
 */
export async function findGenericMunicipalFacilityVenues(db) {
  const rows = await fetchAllVenues(db, BASE_COLUMNS);
  return rows.filter(v => !isIrrelevantVenueName(v.name) && GENERIC_MUNICIPAL_RE.test(v.name ?? ''));
}

/**
 * Report-only — never auto-deleted. True when a venue's name is exactly its
 * own neighborhood (e.g. "Yorkville", "SoHo") — a neighborhood being used
 * as a stand-in venue rather than an actual place. High false-positive
 * risk: some of these (Governors Island, Bushwick) are already
 * can_display=true, suggesting a prior deliberate call to keep them as
 * loose area pins rather than real venues — needs a human decision per row,
 * not an automatic rule.
 */
export async function findNeighborhoodPlaceholderVenues(db) {
  const rows = await fetchAllVenues(db, BASE_COLUMNS);
  return rows.filter(v => v.neighborhood
    && v.name?.trim().toLowerCase() === v.neighborhood.trim().toLowerCase());
}

/**
 * Report-only — never auto-deleted. OSM-sourced venues whose only category
 * is the generic 'Arts & Crafts'/'Shopping' alias — the broadest cut of
 * db/purge-service-trade-venues.js's isGenericOsmCraftShopVenue(), without
 * requiring an empty sub_categories array. This bucket mixes genuine
 * destination businesses (Strand Bookstore, Housing Works Bookstore Cafe,
 * Books Are Magic — all of which plausibly host real events) with
 * anonymous thrift/record/jewelry shops with no event-hosting history —
 * the name alone can't separate them, so this is report-only by design;
 * do not bulk-delete from this list without reviewing each name.
 */
export async function findGenericSingleCategoryShopVenues(db) {
  const rows = await fetchAllVenues(db, 'id, name, address, neighborhood, categories, sub_categories, website_url, geocode_provider, can_display');
  return rows.filter(v =>
    v.geocode_provider === 'OpenStreetMap'
    && Array.isArray(v.categories) && v.categories.length === 1
    && (v.categories[0] === 'Arts & Crafts' || v.categories[0] === 'Shopping'));
}

/**
 * Report-only. Venues named like a meeting point inside a park ("St. Mary's
 * Annual 5K Start", "Pine Grove", an entrance or street corner) that hold
 * NYC Parks events — what nycparks.js now swaps for the parent park. A row
 * here is either old (fix with `npm run repoint-nycparks-rooms`) or a Parks
 * location with no "(in …)" parent on its page: add it to
 * PARENTLESS_MEETING_POINT_PARKS in scrapers/nycparks.js.
 */
export async function findParkMeetingPointVenues(db) {
  const rows = (await fetchAllVenues(db, BASE_COLUMNS))
    .filter(v => isParkMeetingPointName(v.name) && !isGenericRoomName(v.name));
  const withParks = new Set();
  for (let i = 0; i < rows.length; i += 200) {
    const { data, error } = await db.from('events').select('venue_id')
      .eq('source_name', 'NYC Parks').in('venue_id', rows.slice(i, i + 200).map(v => v.id));
    if (error) throw new Error(`events lookup failed: ${error.message}`);
    for (const e of data) withParks.add(e.venue_id);
  }
  return rows.filter(v => withParks.has(v.id));
}

/**
 * Report-only. Leftovers of OSM amenity=community_centre, which
 * local-spots.js stopped querying in 2026-10 (community boards, "Building 8",
 * senior centers and YM-YWHAs all came from it): OSM rows whose only
 * category is the generic 'Community & Culture' and that have never had an
 * event. Mixes real places (Scandinavia House, National Arts Club) with
 * offices and social-service orgs — review by name.
 */
export async function findOsmCommunityCentreLeftovers(db) {
  const rows = await fetchAllVenues(db, BASE_COLUMNS + ', lifetime_event_count, live_event_count');
  return rows.filter(v => v.geocode_provider === 'OpenStreetMap'
    && Array.isArray(v.categories) && v.categories.length === 1 && v.categories[0] === 'Community & Culture'
    && !v.lifetime_event_count && !v.live_event_count
    && !isIrrelevantVenueName(v.name));
}

/**
 * Report-only. Active generic-URL event sources with no pinned venue
 * (event_sources.venue_id). A single-venue site left unpinned makes its own
 * venue row from whatever name the page uses — that is how "Bibliotheque"
 * (no website) ended up beside the OSM "Bibliotheque Cafe & Winebar". Pin
 * single-venue sources; multi-venue calendars are fine unpinned.
 */
export async function findUnpinnedEventSources(db) {
  const { data, error } = await db.from('event_sources')
    .select('id, url, platform, content_kind, last_event_seen_at')
    .eq('status', 'active').is('venue_id', null).order('id');
  if (error) throw new Error(`event_sources lookup failed: ${error.message}`);
  return data;
}

/**
 * Report-only. Near-duplicate venue pairs queue_low_confidence_venue_duplicates
 * flagged for a person (trigram name similarity 0.5–0.85, same place) that
 * nobody has reviewed. The Bibliotheque pair sat here from 2026-10-16.
 */
export async function findPendingDuplicateCandidates(db) {
  const { data, error } = await db.from('venue_duplicate_candidates')
    .select('id, similarity, created_at, a:venue_id_a(id, name, address), b:venue_id_b(id, name, address)')
    .eq('status', 'pending').order('similarity', { ascending: false });
  if (error) throw new Error(`venue_duplicate_candidates lookup failed: ${error.message}`);
  return data;
}

export { deleteVenues } from './purge-service-trade-venues.js';
