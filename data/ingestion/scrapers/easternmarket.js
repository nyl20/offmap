// Eastern Market (easternmarket.org) — Detroit's historic public market and
// its own on-site programming. Not a hand-rolled HTML scrape: the site runs
// WordPress's "The Events Calendar" plugin, which exposes a full, clean,
// paginated JSON REST API — see scrapers/lib/tribeEvents.js (shared, since
// this plugin is common enough to recur on future one-off links).
//
// The feed mixes on-site programming (Holiday Market, Flower Day, tailgates
// — category "events", or sometimes no category at all) with ~230 "Mobile
// Markets" fresh-food-truck stops at small venues scattered across Wayne
// County. Deliberately excluded here (a product decision, not a data-
// quality one) — as an *exclusion* on the "mobile-markets" category slug,
// not an inclusion of "events": some genuine on-site programming (e.g. a
// Lions tailgate) carries no category at all, so an inclusion filter would
// silently drop it too.

import { load } from 'cheerio';
import { fetchTribeEvents } from './lib/tribeEvents.js';

export const name    = 'easternmarket';
export const envKey  = null;
export const markets = ['metro-detroit'];

const EXCLUDED_CATEGORY_SLUG = 'mobile-markets';

// Tribe's JSON embeds title/description as raw HTML entities/tags (e.g.
// "&#8211;", "<p>...</p>") — cheerio is already a dependency, so reuse it
// to decode rather than pulling in a dedicated HTML-entity library.
function decodeHtml(html) {
  if (!html) return null;
  const text = load(`<div>${html}</div>`)('div').text().replace(/\s+/g, ' ').trim();
  return text || null;
}

function buildAddress(venue) {
  if (!venue?.address) return venue?.city ? `${venue.city}, MI` : null;
  const cityZip = [venue.city, ['MI', venue.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return cityZip ? `${venue.address}, ${cityZip}` : venue.address;
}

const VENUE_WEBSITE_URL = 'https://easternmarket.org';
const VENUE_DESCRIPTION = "Detroit's historic public market district — a year-round hub of food vendors, specialty shops, and community events.";

function mapRow(event, venueImageUrl) {
  const venueName = event.venue?.venue ?? null;
  const venueAddress = buildAddress(event.venue);
  if (!venueName || !venueAddress) return null;

  const title = decodeHtml(event.title);
  if (!title || !event.start_date) return null;

  const startTime = new Date(event.start_date.replace(' ', 'T')).toISOString();
  const endTime = event.end_date ? new Date(event.end_date.replace(' ', 'T')).toISOString() : null;

  const cost = (event.cost ?? '').trim();

  return {
    title,
    external_id:      String(event.id),
    venue_name:       venueName,
    venue_address:    venueAddress,
    // Venue-level enrichment fields (distinct from the event-level fields
    // below) — without at least one of these, upsert_venue's can_display
    // gate can never pass for a brand-new (non-permanent) venue; see
    // supabase/migrations_archive/20260804000000_fix_venue_can_display_permanent_bypass.sql.
    // Applied uniformly across every row (not just the main "Eastern
    // Market" venue_name) since the sub-venues this feed also produces
    // (e.g. "Eastern Market, Shed 5") are the same place in practice.
    venue_website_url: VENUE_WEBSITE_URL,
    venue_description: VENUE_DESCRIPTION,
    venue_image_url:  venueImageUrl,
    start_time:       startTime,
    end_time:         endTime,
    timezone:         'America/Detroit',
    // A sensible floor so every row contributes at least one category via
    // classify.js's CATEGORY_ALIASES ('community' -> 'Community & Culture')
    // — several real on-site events here (an art fair, a vinyl fest) don't
    // match any of classify()'s keyword RULES on their own, which
    // previously left their venue with zero categories and therefore
    // permanently undisplayable (same can_display gate noted above).
    // Deliberately NOT 'market'/'Shopping' or 'craft'/'Arts & Crafts':
    // upsert_venue's is_source_suspect check (fixed in
    // 20261128000000_fix_upsert_venue_suspect_null_propagation.sql, but
    // reproduced live before that fix) treats a venue with exactly one
    // category in {Arts & Crafts, Shopping} and no sub-categories as
    // possibly-OSM-suspect — for a brand-new, not-yet-geocoded venue that
    // check's NULL-propagation bug turned into a hard insert failure, not
    // just a false flag. 'Community & Culture' sits outside that check
    // entirely and is an equally honest fit for a public market anyway.
    category:         'community',
    tags:             (event.categories ?? []).map(c => c.name).filter(Boolean),
    description:      decodeHtml(event.description),
    price_text:       cost || null,
    // Blank cost reflects this market's largely free/open-access public
    // programming, not an unknown price — verified against a sample of
    // live "events"-category rows, none of which charge admission.
    is_free:          cost ? 'false' : 'true',
    image_url:        event.image?.url ?? null,
    source_url:       event.url ?? 'https://easternmarket.org/events/',
    source_name:      'Eastern Market',
    confidence_score: 0.9,
    review_status:    'candidate',
  };
}

export async function fetchEvents() {
  const events = await fetchTribeEvents('https://easternmarket.org');

  const included = events.filter(event => {
    const categorySlugs = (event.categories ?? []).map(c => c.slug);
    return !categorySlugs.includes(EXCLUDED_CATEGORY_SLUG);
  });

  // Borrow one representative event image as the venue's own photo — the
  // Tribe API has no separate venue-photo field, and this is cheap (no
  // extra fetch) compared to rendering the homepage just for a hero image.
  const venueImageUrl = included.find(e => e.image?.url)?.image.url ?? null;

  const rows = included.map(event => mapRow(event, venueImageUrl)).filter(Boolean);

  if (!rows.length) {
    console.warn('[easternmarket] 0 events extracted — easternmarket.org may have changed its API shape');
  }
  return rows;
}
