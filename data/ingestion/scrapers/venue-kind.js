// What KIND of place a venue is, from its name, Mapbox POI type and the
// sub-categories its venue-level source gave it, and the categories that
// kind implies. Pure; applied by db/venue-kind-categories.js.
//
// Why: a venue's categories are a union. Event-only venues (permanence
// 'legacy' / 'evidence' / null) take every category of every event ever held
// there (see 20261217000000_venue_categories_not_from_events.sql). Keyword
// and OSM-tag rules also misread some venue-only listings. The 2026-12-10
// audit found:
//   - parks in Talks & Education (NYC Parks "workshop" programs), Wellness,
//     Music and even Nightlife;
//   - nightclubs in Talks from one book-club or workshop night;
//   - antique malls, bookstores and auction houses called "...Gallery" in
//     Visual Arts & Museums;
//   - concert halls and performing-arts centres in Visual Arts & Museums
//     (OSM amenity=arts_centre → 'Art');
//   - pottery and paint-and-sip studios in Visual Arts & Museums instead of
//     Arts & Crafts.
// Each rule below is deliberately narrow: a false match gets locked.

const OUTDOOR_SUBS = new Set(['Hiking', 'Birdwatching', 'Garden Tour', 'Stargazing', 'Paddling', 'Park Cleanup']);

// Category each known sub-category belongs to (mirrors SUBCATEGORY_CATEGORIES
// in packages/shared/src/categories.ts, trimmed to what the rules need).
const SUB_OWNER = {
  'Live Music': ['Music'], Festival: ['Music'], 'DJ Set': ['Music'],
  'Club Night': ['Nightlife'], 'Bar Crawl': ['Nightlife'],
  Exhibit: ['Visual Arts & Museums'],
  Theater: ['Arts & Performance'], Comedy: ['Arts & Performance'], Drag: ['Arts & Performance'],
  Dance: ['Arts & Performance'], Burlesque: ['Arts & Performance'], 'Spoken Word': ['Arts & Performance'],
  Film: ['Arts & Performance'],
  Pottery: ['Arts & Crafts'], Weaving: ['Arts & Crafts'], 'Fiber Arts': ['Arts & Crafts'],
  'Paint & Sip': ['Arts & Crafts'], 'Jewelry Making': ['Arts & Crafts'], Drawing: ['Arts & Crafts'],
  'Craft Workshop': ['Arts & Crafts'], 'Craft Fair': ['Arts & Crafts'],
  Lecture: ['Talks & Education'], Workshop: ['Talks & Education'], 'Book Club': ['Talks & Education'],
  Tour: ['Talks & Education'], 'Author Event': ['Talks & Education'],
  Volunteering: ['Community & Culture'], 'Cultural Festival': ['Community & Culture'],
  Parade: ['Community & Culture'], Civic: ['Community & Culture'], Fundraiser: ['Community & Culture'],
  Celebration: ['Community & Culture'],
  Active: ['Wellness'], Mindfulness: ['Wellness'],
  Market: ['Shopping'], 'Farmers Market': ['Shopping'],
};
const keepSubs = (subs, cats) =>
  (subs ?? []).filter(s => !SUB_OWNER[s] || SUB_OWNER[s].some(c => cats.includes(c)));

// ------------------------------------------------------------------ parks ---
// "Something Park", gardens, nature centres, beaches, preserves, NYC Parks
// "Triangles" and the like. A park visitor centre or nature centre is still a
// park place; a museum, historic house, theater or beer garden in a park is not.
const PARK_NAME_RE = /\b(park|parks|playground|gardens?|botanic(al)? gardens?|arboretum|nature (center|centre|preserve|sanctuary)|preserve|beach|boardwalk|greenway|wildlife refuge|salt marsh|urban farm|community farm)\b|\btriangle$|\bsquare park\b/i;
// "Park" used as a street or neighbourhood, not a park.
const PARK_STREET_RE = /\bpark (avenue|ave|slope|row|place|pl|street|st|blvd|boulevard|drive|dr|terrace|road|rd|lane|ln|ridge|hill|west|east)\b|^painting on park$|\bon park\b/i;
const NOT_A_PARK_RE = /\b(museum|galler(y|ies)|galerie|theat(er|re)|cinema|library|hall|armory|arsenal|stadium|arena|house|mansion|cottage|homestead|farmhouse|historical|historic|society|school|academy|college|university|church|cathedral|temple|synagogue|hotel|restaurant|caf[eé]|bar|pub|grill|kitchen|tavern|lounge|club|rooftop|studio|studios|beer garden|biergarten|madison square garden|olive garden|apartments?|condos?|residences?|tower|mall|market|store|shop|antiques?|bbq|bowl|rink|room|recreation cent(er|re)|winter garden|art|arts? cent(er|re)|cultur(e|al))\b|^tba\b/i;
const PARK_POI = new Set(['park', 'garden', 'nature_reserve', 'playground', 'beach', 'dog_park']);
const NON_PARK_POI = new Set(['museum', 'art_gallery', 'theatre', 'library', 'restaurant', 'bar', 'nightclub', 'music_venue', 'cafe', 'hotel', 'book_store']);

export function isParkLike({ name, poi_categories }) {
  const n = String(name ?? '');
  const poi = poi_categories ?? [];
  if (NOT_A_PARK_RE.test(n)) return false;
  if (poi.some(p => NON_PARK_POI.has(p))) return false;
  if (PARK_NAME_RE.test(n) && !PARK_STREET_RE.test(n)) return true;
  return poi.some(p => PARK_POI.has(p));
}

// -------------------------------------------------------- nightlife venues ---
const NIGHTLIFE_POI = new Set(['nightclub', 'music_venue', 'concert_hall', 'gay_bar']);
const BAR_POI = new Set(['bar', 'cocktail_bar', 'pub', 'lounge', 'wine_bar', 'brewery']);
const NIGHTLIFE_EXEMPT_POI = new Set(['museum', 'art_gallery', 'book_store', 'library', 'theatre', 'park', 'community_center']);
const NIGHTLIFE_ALLOWED = ['Music', 'Nightlife', 'Arts & Performance'];

function isNightlifeVenue(v) {
  const poi = v.poi_categories ?? [];
  if (poi.some(p => NIGHTLIFE_EXEMPT_POI.has(p))) return false;
  if (poi.some(p => NIGHTLIFE_POI.has(p))) return true;
  return poi.some(p => BAR_POI.has(p)) && (v.categories ?? []).includes('Nightlife');
}

// ------------------------------------------- shops called "...Gallery" -----
// OSM shop=* sub-categories (scrapers/local-spots.js SHOP_SUBCATEGORY). A
// shop tag means OSM mapped the place as a shop, not tourism=gallery.
const SHOP_SUBS = new Set(['Antiques', 'Books', 'Second-Hand', 'Vintage', 'Charity Shop', 'Music']);
const RETAIL_NAME_RE = /\b(antiques?|auction(s|eers?)?|book ?stores?|book ?shops?|books|booksellers?|comics?|records|thrift|consignment|emporium|store|shop)\b/i;
// A name that also says gallery/museum keeps Visual Arts ("Leica Store and Gallery").
const ART_VENUE_NAME_RE = /\b(galler(y|ies)|galerie|galleria|museum)\b/i;

// --------------------------------------------- performing-arts venues ------
export const PERFORMANCE_NAME_RE = /\b(theat(er|re)s?|playhouse|auditorium|performing arts|symphony|philharmonic|opera|ballet|dance|concert|music hall|hall|stage|armory|acting)\b/i;
const MUSIC_NAME_RE = /\b(symphony|philharmonic|concert|music|jazz|orchestra)\b/i;

// --------------------------------------------------- craft studios ---------
export const CRAFT_NAME_RE = /\b(clay|pottery|potters?|ceramics?|paint(ing)? with a twist|palette|wine (&|and) design|glass|printmaking|print ?space|press|textiles?|crafts?|craftsman|craftspring|sewing|knit\w*|fiber)\b/i;
const CRAFT_SUBS = new Set(['Pottery', 'Paint & Sip', 'Fiber Arts', 'Weaving', 'Craft Workshop', 'Jewelry Making', 'Drawing']);

// ------------------------------------------- museums & historic houses ----
// A museum's own categories are about the museum. Ones that only an event
// held there could have given it — a Parks nature walk on the grounds
// (Outdoors), a holiday market (Shopping), a fashion show, a 5K or yoga
// class (Wellness) — are stripped. Before 20261217000000 every event's
// categories stuck to the venue for good; Intrepid Museum ended up a
// "Wellness" place, Lefferts Historic House an "Outdoors" one.
const MUSEUM_NAME_RE = /\b(museums?|galler(y|ies)|galerie|kunsthalle|historic(al)? (house|site|society)|historical society|mansion|homestead|farmhouse|heritage cent(er|re)|art cent(er|re)|cent(er|re) for (contemporary )?arts?)\b/i;
const MUSEUM_POI = new Set(['museum', 'art_gallery', 'history_museum', 'art_museum', 'science_museum']);
// Not Nightlife: some "galleries" are party venues (Tangent Gallery, Detroit).
const MUSEUM_EVENT_ONLY = new Set(['Outdoors & Nature', 'Shopping', 'Fashion', 'Wellness']);

function isMuseumLike(v) {
  const name = String(v.name ?? '');
  if (RETAIL_NAME_RE.test(name.replace(/\b(museum|gallery) (store|shop)\b/i, ''))) return false;
  return MUSEUM_NAME_RE.test(name) || (v.poi_categories ?? []).some(p => MUSEUM_POI.has(p));
}

// ------------------------------------------------------------- wellness ----
// Wellness is a kind of PLACE only for gyms, studios, spas and the like. A
// yoga class or 5K held at a church, pier, café or museum makes the EVENT
// Wellness, not the venue. Stripped when the venue has another category to
// fall back on (an empty array would hide it: venue_display_ok).
const WELLNESS_NAME_RE = /\b(gym|fit|yoga|pilates|spa|wellness|meditation|dharma|zen|sangha|healing|barre|cycl(e|ing) studio|spin|boxing|climbing|bouldering|crossfit|martial arts?|jiu[- ]?jitsu|karate|taekwondo|kung fu|dojo|massage|sauna|bathhouse|banya|float|reiki|breathwork|run(ning)? club|recreation cent(er|re)|rec cent(er|re)|field house|play cent(er|re)|ice rink|skating|aquatic|natatorium|pool)/i;
const WELLNESS_POI = new Set(['gym', 'fitness_center', 'yoga_studio', 'spa', 'sports_club', 'martial_arts', 'climbing', 'massage', 'wellness', 'sauna', 'pilates_studio']);
const WELLNESS = 'Wellness';

function isWellnessBusiness(v) {
  return WELLNESS_NAME_RE.test(String(v.name ?? '')) || (v.poi_categories ?? []).some(p => WELLNESS_POI.has(p));
}

const VAM = 'Visual Arts & Museums';
const uniq = xs => [...new Set(xs)];
const sameSet = (a, b) => a.length === b.length && a.every(x => b.includes(x));

/**
 * The categories a venue's kind implies, or null when no rule applies or
 * nothing would change. `v` needs name, categories, sub_categories,
 * poi_categories, exhibition_series_count.
 */
export function venueKindCorrection(v) {
  const cats = v.categories ?? [];
  const subs = v.sub_categories ?? [];
  const name = String(v.name ?? '');
  const noExhibitions = !(v.exhibition_series_count > 0);
  let rule = null;
  let next = null;

  if (isParkLike(v)) {
    rule = 'park';
    next = ['Outdoors & Nature'];
  } else if (isNightlifeVenue(v)) {
    const kept = cats.filter(c => NIGHTLIFE_ALLOWED.includes(c));
    if (kept.length) { rule = 'nightlife'; next = kept; }
  } else if (cats.includes(VAM) && noExhibitions && (subs.some(s => SHOP_SUBS.has(s))
    || (RETAIL_NAME_RE.test(name) && !ART_VENUE_NAME_RE.test(name.replace(/\bantiques? gallery\b/i, ''))))) {
    rule = 'shop-not-gallery';
    next = uniq([...cats.filter(c => c !== VAM), 'Shopping']);
  } else if (cats.includes(VAM) && noExhibitions && !subs.includes('Exhibit')
    && PERFORMANCE_NAME_RE.test(name) && !ART_VENUE_NAME_RE.test(name) && !/\b(art|cultur(e|al))\b/i.test(name)) {
    rule = 'performance-venue';
    next = uniq([...cats.filter(c => c !== VAM), 'Arts & Performance', ...(MUSIC_NAME_RE.test(name) ? ['Music'] : [])]);
  } else if (cats.includes(VAM) && noExhibitions && !subs.includes('Exhibit') && !ART_VENUE_NAME_RE.test(name)
    && (subs.some(s => CRAFT_SUBS.has(s)) || CRAFT_NAME_RE.test(name))) {
    rule = 'craft-studio';
    next = uniq([...cats.filter(c => c !== VAM), 'Arts & Crafts']);
  } else if (cats.includes(VAM) && isMuseumLike(v) && cats.some(c => MUSEUM_EVENT_ONLY.has(c))) {
    rule = 'museum';
    next = cats.filter(c => !MUSEUM_EVENT_ONLY.has(c));
  }

  // Applies on top of whichever rule above matched (or none).
  const base = next ?? cats;
  if (base.includes(WELLNESS) && base.length > 1 && !isWellnessBusiness(v)) {
    rule ??= 'wellness-not-business';
    next = base.filter(c => c !== WELLNESS);
  }

  if (!rule || sameSet(next, cats)) return null;
  // Keep the stored order where possible, so diffs read naturally.
  const categories = [...cats.filter(c => next.includes(c)), ...next.filter(c => !cats.includes(c))];
  let sub_categories = keepSubs(subs, categories);
  if (rule === 'park') sub_categories = subs.filter(s => OUTDOOR_SUBS.has(s));
  if (rule === 'shop-not-gallery') sub_categories = sub_categories.filter(s => s !== 'Exhibit');
  return { rule, categories, sub_categories };
}
