import fetch from 'node-fetch';
import { load } from 'cheerio';
import { isGenericRoomName, isParkMeetingPointName } from './utils.js';

export const name   = 'nycparks';
export const envKey = null;

// https://www.nycgovparks.org/events serves full Schema.org Event microdata
// in static HTML (not JS-rendered, despite older assumptions) and isn't
// blocked by robots.txt. 50 events/page, paginated /events/p2, /events/p3, …
// up to several hundred pages reaching years out. We cap at MAX_PAGES since
// density falls off fast — page 20 already reaches ~2 weeks out.
const BASE      = 'https://www.nycgovparks.org';
// Raised from 20 to 30 on 2026-12-15: about half of each page is now
// filtered out before the slow per-row insert loop, so it's cheap to look
// further ahead (to ~3 weeks out).
const MAX_PAGES = 30;

export const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
};

// NYC Parks' own tags ("Shape Up NYC", "Arts & Crafts", "Urban Park
// Rangers", …), each mapped EXACTLY to offmap categories. Passed to classify()
// as category_hints, so an event carrying several tags gets each one's
// category.
//
// This used to be a first-match substring scan to ONE label, which misfiled
// a lot (2026-12-10 audit of 774 events):
// - "Dance Classes / Exercise Classes" → Music.
// - "Arts & Crafts" → 'Art' → Visual Arts & Museums, or Talks when
//   "Workshop"/"Education" came first.
// - "Recreation Center Programming" → Wellness for any rec-center craft.
// - "Running/Jogging" → Community.
// - "Food" → Shopping.
// - The substring "Art" also matched "Martial Arts".
// Tags absent here (Best for Kids, Seniors, Games, Accessible Activities,
// Recreation Center Programming, Food, Winter Holidays, …) describe audience
// or setting, not activity, so they add nothing.
const FITNESS_TAGS = new Set([
  'Fitness', 'Shape Up NYC', 'Exercise Classes', 'Outdoor Fitness', 'Yoga & Pilates Classes',
  'Strength Training/Weightlifting', 'Running/Jogging', 'Sports', 'Basketball/Netball', 'Ice Skating',
]);
const TAG_CATEGORY = {
  Concerts: 'Music', Music: 'Music',
  Theater: 'Arts & Performance', Film: 'Arts & Performance', Movies: 'Arts & Performance',
  'Arts & Crafts': 'Arts & Crafts',
  Art: 'Visual Arts & Museums', Exhibits: 'Visual Arts & Museums',
  Education: 'Talks & Education', 'STEM Classes': 'Talks & Education', History: 'Talks & Education',
  Tours: 'Talks & Education', Talks: 'Talks & Education', Workshops: 'Talks & Education',
  Nature: 'Outdoors & Nature', Wildlife: 'Outdoors & Nature', Birding: 'Outdoors & Nature',
  Hiking: 'Outdoors & Nature', Gardening: 'Outdoors & Nature', 'Urban Park Rangers': 'Outdoors & Nature',
  Waterfront: 'Outdoors & Nature', Astronomy: 'Outdoors & Nature', Fishing: 'Outdoors & Nature',
  'Fall Foliage': 'Outdoors & Nature',
  Volunteer: 'Community & Culture', "It's My Park": 'Community & Culture',
  Festivals: 'Community & Culture', 'Community Input Meetings': 'Community & Culture',
  Markets: 'Shopping', 'Farmers Markets': 'Shopping',
};

export function mapCategories(tags) {
  const out = new Set();
  const fitness = tags.some(t => FITNESS_TAGS.has(t));
  if (fitness) out.add('Wellness');
  for (const tag of tags) {
    // A dance class next to fitness tags is a workout; otherwise it's dance.
    if (tag === 'Dance' || tag === 'Dance Classes') out.add(fitness ? 'Wellness' : 'Arts & Performance');
    // "Art" next to "Arts & Crafts" is the craft itself, not an exhibition.
    else if (tag === 'Art' && tags.includes('Arts & Crafts')) continue;
    else if (TAG_CATEGORY[tag]) out.add(TAG_CATEGORY[tag]);
  }
  return [...out];
}

// ── What we don't list (user decision 2026-12-15) ─────────────────────────
// About two-thirds of the Parks feed is Shape Up NYC gym classes (Zumba, Bodyweight Circuit,
// Yoga, Step Aerobics …). They aren't something to go out for, so they're
// dropped. The judgment uses Parks' own tags: a "class" tag drops the event
// unless it also carries a real-programming ("keep") tag. "Alice's
// Terracotta Garden" (an exhibit tagged Walking) and the Christmas Bird
// Count (Birding + Walking) survive. Running groups (NYRR Open Run, Harlem
// Run) are kept on purpose.
const CLASS_TAGS = new Set([
  'Shape Up NYC', 'Exercise Classes', 'Fitness', 'Outdoor Fitness', 'Yoga & Pilates Classes',
  'Strength Training/Weightlifting', 'Dance Classes', 'Sports', 'Basketball/Netball', 'Soccer',
  'Walking',
]);
const KEEP_TAGS = new Set([
  'Running/Jogging',
  'Art', 'Exhibits', 'History', 'Tours', 'Nature', 'Wildlife', 'Birding', 'Hiking',
  'Urban Park Rangers', 'Volunteer', "It's My Park", 'Festivals', 'Concerts', 'Music',
  'Theater', 'Film', 'Movies', 'Talks', 'Workshops', 'Education', 'STEM Classes', 'Astronomy',
  'Gardening', 'Arts & Crafts', 'Waterfront',
]);
// Untagged or mis-tagged classes ("Dance Aerobics" has only Dance + Rec
// Center). Applies only when no keep tag is present.
const CLASS_TITLE = /\b(zumba|aerobics?|cardio|circuit|boot ?camp|pilates|yoga|hiit|tai chi|strength|stretch(ing)?|toning|sculpt|dance fitness|line dance|step)\b/i;

/**
 * Why a Parks listing is left out, or null to keep it:
 * 'class' (fitness/exercise class), 'audience' (Seniors, rec-center kids'
 * programming), or 'virtual' (no place to go on a map). Exported for
 * pipelines/purge-nycparks-excluded.js, which applies it to stored rows.
 */
export function excludedParksReason(tags, title) {
  const t = tags ?? [];
  if (t.includes('Virtual/Online Events')) return 'virtual';
  if (t.includes('Seniors')) return 'audience';
  if (t.includes('Best for Kids') && t.includes('Recreation Center Programming')) return 'audience';
  if (t.some(x => KEEP_TAGS.has(x))) return null;
  if (t.some(x => CLASS_TAGS.has(x))) return 'class';
  if (CLASS_TITLE.test(title ?? '')) return 'class';
  return null;
}

// Most streetAddress values are a bare street segment ("Riverside Dr & W
// 150th St"), but some already come fully formed with city/state/zip baked
// in by the CMS — detect that case so we don't double-append the borough.
export function buildVenueAddress(streetAddress, venueName, borough) {
  if (streetAddress && /[A-Z]{2}\s*\d{5}/.test(streetAddress)) return streetAddress;
  const base = streetAddress || venueName;
  return borough ? `${base}, ${borough}, NY` : `${base}, New York, NY`;
}

// The location markup is `at <span itemprop="name">Dance Room</span> (in
// Hamilton Fish Recreation Center)<span itemprop="address">…` — the
// containing facility is a bare text node outside any itemprop. A generic
// room/sub-area name on its own made every room its own venue ("Dance Room",
// "Multi-Use Room B"…), so for those use the parent facility instead. Real
// sub-places keep their own name: "Arsenal (in Central Park)", "Conference
// House Museum (in Conference House Park)".
// The same goes for a meeting point inside a park — a race start ("St.
// Mary's Annual 5K Start (in St. Mary's Park)"), an entrance, a street
// corner ("135th Street and St. Nicholas Avenue (in St. Nicholas Park)"),
// "Pine Grove (in Forest Park)". Those became venues of their own, and a
// street-corner name was then dropped (event and all) by the street-segment
// rule in isIrrelevantVenueName.
export function resolveVenueName($loc) {
  const name = $loc.find('[itemprop="name"]').first().text().trim();
  if (!name) return 'NYC Park';
  if (!isGenericRoomName(name) && !isParkMeetingPointName(name)) return name;
  const parent = $loc.text().match(/\(in\s+([^)]+)\)/)?.[1]?.replace(/\s+/g, ' ').trim();
  return parent || parentlessMeetingPointPark(name) || name;
}

// A few Parks locations are a meeting point with NO "(in …)" parent on the
// page — the weekly NYRR Open Run in St. Mary's Park is listed only as
// "St. Mary's Annual 5K Start" (East 149th and Eagle Ave). Name the park
// here; the value must match the existing park row's name so the
// "<Park>, <Borough>, NY" key lands on it. New ones surface in
// `npm run audit-venue-quality` (park meeting points bucket).
const PARENTLESS_MEETING_POINT_PARKS = new Map([
  ["st. mary's annual 5k start", "St. Mary's Park"],
]);

export function parentlessMeetingPointPark(name) {
  return PARENTLESS_MEETING_POINT_PARKS.get(String(name ?? '').trim().toLowerCase().replace(/[‘’]/g, "'")) ?? null;
}

// Shape Up NYC and similar Parks classes are often held in public-school
// gyms ("George Washington Carver High School for the Sciences", "P.S./I.S.
// 109", "Queens Community House Beacon @ PS 149"). A school isn't somewhere
// people can just go, so those events are skipped (user decision 2026-12-08).
// Checks the listed name and the "(in …)" parent, since a room like
// "Gymnasium (in P.S. 12)" resolves to its parent. Mirrors the school clauses
// of venue_host_only_name_match(), but a P.S./I.S./J.H.S./M.S. number can
// appear anywhere in the name, not only at the start.
const SCHOOL_PATTERNS = [
  /(^|[\s@(\/-])(P\.?\s?S\.?|I\.?\s?S\.?|M\.?\s?S\.?|J\.?\s?H\.?\s?S\.?)(\s?\/\s?(I\.?\s?S\.?|M\.?\s?S\.?))?(?:(?<=\.)\s*|\s+)\d/i, // not "MoMA PS1"
  /\b(high|middle|elementary|intermediate|junior high) school\b/i,
];

export function isSchoolName(name) {
  const text = String(name ?? '').trim();
  return !!text && SCHOOL_PATTERNS.some(p => p.test(text));
}

export function isSchoolLocation($loc) {
  const name   = $loc.find('[itemprop="name"]').first().text().trim();
  const parent = $loc.text().match(/\(in\s+([^)]+)\)/)?.[1];
  return isSchoolName(name) || isSchoolName(parent);
}

function parseEvent($, el) {
  const $el   = $(el);
  const $link = $el.find('h3.event-title a').first();
  const title = $link.text().trim();
  const href  = $link.attr('href');
  if (!title || !href) return null;

  const startRaw = $el.find('meta[itemprop="startDate"]').attr('content');
  if (!startRaw) return null;
  const start = new Date(startRaw);
  if (isNaN(start)) return null;

  const categories = $el.find('p > span > a[href^="/events/"]').map((_, a) => $(a).text().trim()).get();
  const skipped    = excludedParksReason(categories, title);
  if (skipped) return { skipped };

  const endRaw = $el.find('meta[itemprop="endDate"]').attr('content');
  const end    = endRaw ? new Date(endRaw) : null;

  const $loc          = $el.find('[itemprop="location"]').first();
  if (isSchoolLocation($loc)) return null;
  const venueName      = resolveVenueName($loc);
  // A meeting point's streetAddress is the corner/entrance, not the park's.
  // Parks are keyed "<Park>, <Borough>, NY" (no street) — dropping it here
  // lands the event on that existing park row instead of a second copy of
  // the park at every entrance. Rooms keep theirs: it's the facility's.
  const listedName     = $loc.find('[itemprop="name"]').first().text().trim();
  const atMeetingPoint = venueName !== listedName && !isGenericRoomName(listedName);
  const streetAddress  = atMeetingPoint ? null : ($loc.find('meta[itemprop="streetAddress"]').attr('content') || null);
  const borough        = $loc.find('[itemprop="addressLocality"]').first().text().trim() || null;

  const description = $el.find('[itemprop="description"]').first().text().trim() || null;
  const isFree       = /free!?/i.test($el.find('p').first().text());

  const imgSrc  = $el.find('img').first().attr('src');
  const imageUrl = imgSrc ? (imgSrc.startsWith('http') ? imgSrc : `${BASE}${imgSrc}`) : null;

  return {
    title,
    venue_name:    venueName,
    venue_address: buildVenueAddress(streetAddress, venueName, borough),
    venue_city:    borough,
    venue_region:  'NY',
    venue_country: 'US',
    venue_lat:     null, // no coordinates in the markup — geocoder resolves from the address
    venue_lng:     null,
    start_time:    start.toISOString(),
    end_time:      end && !isNaN(end) ? end.toISOString() : null,
    timezone:      'America/New_York',
    category:      null,
    category_hints: mapCategories(categories),
    // The old mapper's default, now only when no tag or keyword placed it.
    fallback_category_hints: ['Community & Culture'],
    tags:          categories,
    description,
    price_text:    isFree ? 'Free' : null,
    is_free:       isFree ? 'true' : 'false',
    image_url:     imageUrl,
    source_url:    href.startsWith('http') ? href : `${BASE}${href}`,
    source_name:   'NYC Parks',
    confidence_score: 0.85,
    review_status: 'candidate',
  };
}

export async function fetchEvents() {
  const rows = [];
  const seen = new Set();
  const skippedByReason = {};

  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = page === 1 ? `${BASE}/events` : `${BASE}/events/p${page}`;
    const res = await fetch(url, { headers: HEADERS });
    if (!res.ok) throw new Error(`NYC Parks HTTP ${res.status}`);

    const $ = load(await res.text());
    const $events = $('div[itemtype="http://schema.org/Event"]');
    if (!$events.length) break;

    // `fresh` counts listings not seen on an earlier page, kept or not, so a
    // page that happens to be all classes doesn't end pagination early.
    let added = 0;
    let fresh = 0;
    $events.each((_, el) => {
      const row = parseEvent($, el);
      if (!row) return;
      const key = row.skipped ? $(el).find('h3.event-title a').first().attr('href') : row.source_url;
      if (!key || seen.has(key)) return;
      seen.add(key);
      fresh++;
      if (row.skipped) {
        skippedByReason[row.skipped] = (skippedByReason[row.skipped] ?? 0) + 1;
        return;
      }
      rows.push(row);
      added++;
    });

    console.log(`[nycparks] page ${page}: ${added} events (${fresh - added} excluded)`);
    if (fresh === 0) break;
    if (page < MAX_PAGES) await new Promise(r => setTimeout(r, 200));
  }

  console.log(`[nycparks] excluded at source: ${JSON.stringify(skippedByReason)}`);
  return rows;
}
