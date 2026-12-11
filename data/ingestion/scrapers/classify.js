// Centralized two-level category classification for events and venues.
//
// `categories` is a controlled vocabulary — schema-enforced via a CHECK
// constraint (offmap/supabase/migrations_archive/20260626000000_add_categories.sql).
// CATEGORIES below must stay in sync with that constraint.
//
// `sub_categories` is intentionally freeform: add a rule to RULES/HARD_RULES
// and a new sub-category value appears in the data with no schema change.
//
// This is called from db/funnel.js (insertEvent/upsertVenue) — the same
// central place normalized_title/search_text are computed — so no scraper
// needs its own category mapping.

export const CATEGORIES = [
  'Music',
  'Nightlife',
  'Visual Arts & Museums',
  'Arts & Crafts',
  'Arts & Performance',
  'Outdoors & Nature',
  'Community & Culture',
  'Talks & Education',
  'Wellness',
  'Fashion',
  'Shopping',
];

// Secondary signal: matched against the raw scraper-supplied `category`
// string (already a per-source label, e.g. nycparks' own "Cultural"/"Market"
// buckets — see scrapers/nycparks.js) by exact match. The keyword RULES below
// are the primary signal and read title/description/tags/venue_name instead.
const CATEGORY_ALIASES = {
  art: 'Visual Arts & Museums',
  museum: 'Visual Arts & Museums',
  gallery: 'Visual Arts & Museums',
  music: 'Music',
  nature: 'Outdoors & Nature',
  wellness: 'Wellness',
  education: 'Talks & Education',
  market: 'Shopping',
  cultural: 'Community & Culture',
  festival: 'Community & Culture',
  film: 'Arts & Performance',
  performance: 'Arts & Performance',
  community: 'Community & Culture',
  shop:      'Shopping',
  craft:     'Arts & Crafts',
  club:      'Nightlife',
};

// Music-genre labels some sources pass as their raw `category` — notably
// scrapers/residentadvisor.js, whose rows used to carry `category: genres[0]`
// ("Techno", "House", …). None of these appeared in CATEGORY_ALIASES, so
// those events (no description either) matched nothing and ended up with
// `categories = []`. Exact match on the lowercased category string, same as
// CATEGORY_ALIASES — deliberately NOT run as free-text regexes over
// title/description, since bare words like "house", "bass", "pop" or
// "experimental" are far too ambiguous in prose ("open house").
const MUSIC_GENRE_ALIASES = new Set([
  'house', 'deep house', 'tech house', 'progressive house', 'acid house',
  'techno', 'dub techno', 'minimal', 'acid', 'electro', 'electronic',
  'ghetto tech', 'ghettotech', 'bass', 'drum & bass', 'drum and bass', 'dnb',
  'dubstep', 'breakbeat', 'breaks', 'garage', 'uk garage', 'trance',
  'ambient', 'downtempo', 'experimental', 'disco', 'nu disco', 'italo disco',
  'funk / soul', 'funk', 'soul', 'hip-hop', 'hip hop', 'rap', 'r&b',
  'amapiano', 'afrobeat', 'afrobeats', 'afro house', 'reggaeton', 'dancehall',
  'reggae', 'dub', 'jungle', 'footwork', 'jersey club', 'baile funk',
  'pop', 'rock', 'indie', 'jazz', 'latin', 'industrial', 'hardcore', 'gabber',
]);

// Phrases that always resolve to a fixed multi-category + sub-category pair,
// regardless of any other signal in the text.
const HARD_RULES = [
  // Food & Drink deliberately doesn't exist as a category (see classify()'s
  // doc comment) — a farmers market is fundamentally a shopping activity
  // (browsing/buying from stalls), so that half of the signal survives on
  // its own; "eating/drinking" alone isn't a category here.
  { test: /farmers market/, categories: ['Shopping'], subCategories: ['Farmers Market'] },
  { test: /sample sale/,    categories: ['Fashion', 'Shopping'], subCategories: ['Sample Sale'] },
];

// Keyword -> category/sub-category rules. Order doesn't matter — every
// matching rule contributes (categories and sub-categories both dedup via
// Set), so a single event can land in several buckets at once (e.g. a
// "vintage clothing pop-up" hits both Fashion and Shopping).
const RULES = [
  // Music
  { test: /\b(concert|gig|live music|karaoke night|dj set|album release|listening party|jam session)\b/, categories: ['Music'], subCategories: ['Live Music'] },
  // A bare "open mic" is a music night by default, but not a poetry/
  // literary or stand-up one (common at bookstores and comedy clubs — those
  // are caught by the Spoken Word / Comedy rules below).
  { test: /^(?![\s\S]*\b(poetry|poems?|poets?|writers?|writing|writes|literary|readings?|comedy|comedians?|stand-?up)\b)[\s\S]*\bopen mic\b/, categories: ['Music'], subCategories: ['Live Music'] },
  { test: /\bmusic festival\b/, categories: ['Music'], subCategories: ['Festival'] },
  { test: /\b(djs?|b2b|all night long)\b/, categories: ['Music'], subCategories: ['DJ Set'] },

  // Nightlife
  { test: /\b(nightclub|club night|rave|afterparty|after-party|warehouse party|bottle service)\b/, categories: ['Nightlife'], subCategories: ['Club Night'] },
  { test: /\b(bar crawl|pub crawl)\b/, categories: ['Nightlife'], subCategories: ['Bar Crawl'] },

  // Visual Arts & Museums
  { test: /\b(museum|gallery|art exhibit|exhibition|art installation)\b/, categories: ['Visual Arts & Museums'], subCategories: ['Exhibit'] },

  // Arts & Crafts
  { test: /\b(craft fair|craft market)\b/, categories: ['Arts & Crafts'], subCategories: ['Craft Fair'] },
  { test: /\b(pottery|ceramics|wheel throwing|hand-?building|clay (workshop|class|night|studio))\b/, categories: ['Arts & Crafts'], subCategories: ['Pottery'] },
  { test: /\b(knitting|knit night|knit (and|&|n) sip|knit club|stitch club|crochet|sewing|embroidery|cross-?stitch|needlepoint|quilting|mending|visible mending|macrame|weaving (workshop|class)|punch needle|tufting)\b/, categories: ['Arts & Crafts'], subCategories: ['Fiber Arts'] },
  { test: /\b(paint and sip|paint & sip|paint n sip|sip and paint|sip & paint|sip n paint|painting class|painting workshop|watercolou?r (workshop|class))\b/, categories: ['Arts & Crafts'], subCategories: ['Paint & Sip'] },
  { test: /\b(jewelry making|jewellery making|jewelry workshop|chainmail|beading|bead workshop)\b/, categories: ['Arts & Crafts'], subCategories: ['Jewelry Making'] },
  { test: /\b(figure drawing|life drawing|drawing class|drawing workshop|sketch night|croquis)\b/, categories: ['Arts & Crafts'], subCategories: ['Drawing'] },
  // Specific "making" phrases only — bare "printing"/"glass"/"leather" are
  // far too ambiguous in prose (an exhibition of prints, a glass of wine).
  { test: /\b(candle[- ]making|candle workshop|terrarium|wreath[- ]making|flower arranging|floral (design )?workshop|bouquet workshop|calligraphy|block printing (workshop|class)|printmaking (workshop|class|studio)|screen ?printing (workshop|class)|bookbinding|soap[- ]making|mosaic (workshop|class)|woodworking|leather ?(working|craft|workshop|class)|stained glass (workshop|class)|glassblowing|neon sign making|collage (workshop|night)|zine[- ]making|craft night|crafternoon|diy workshop)\b/, categories: ['Arts & Crafts'], subCategories: ['Craft Workshop'] },

  // Arts & Performance
  // Bare "play"/"musical" are not used here: "DJs play house", "a musical
  // journey", "learn-and-play" and "McCarren Play Center" (a rec center whose
  // name rides along) tagged ~50 club nights and gym classes as Theater
  // (2026-12-10 audit). Only noun phrases that name a stage show count.
  { test: /\b(theater|theatre|broadway|off-broadway|(a|the|new|one-act|stage|staged|original) (play|musical)|play reading|musicals)\b/, categories: ['Arts & Performance'], subCategories: ['Theater'] },
  { test: /\b(comedy show|stand-?up)\b/, categories: ['Arts & Performance'], subCategories: ['Comedy'] },
  { test: /\b(drag show|drag brunch|drag bingo)\b/, categories: ['Arts & Performance'], subCategories: ['Drag'] },
  { test: /\b(ballet|opera|dance performance)\b/, categories: ['Arts & Performance'], subCategories: ['Dance'] },
  { test: /\b(burlesque|cabaret)\b/, categories: ['Arts & Performance'], subCategories: ['Burlesque'] },
  { test: /\b(poetry slam|spoken word)\b/, categories: ['Arts & Performance'], subCategories: ['Spoken Word'] },
  { test: /\b(poetry|poets?|writers?|writing|literary|readings?) open mic\b|\bopen mic\b[^.]{0,60}\b(poetry|poets?|writers?|writing|literary|readings?)\b|\b(writing|poetry) workshop\b[^.]{0,80}\bopen mic\b/, categories: ['Arts & Performance'], subCategories: ['Spoken Word'] },
  { test: /\b(film screening|movie night|short film)\b/, categories: ['Arts & Performance'], subCategories: ['Film'] },
  { test: /\bdocumentary(?:ies)?\b/, categories: ['Arts & Performance'], subCategories: ['Film'] },
  { test: /\bfilm festival\b/, categories: ['Arts & Performance'], subCategories: ['Film'] },

  // Outdoors & Nature
  { test: /\b(hike|hiking|nature walk|trail walk)\b/, categories: ['Outdoors & Nature'], subCategories: ['Hiking'] },
  { test: /\b(birdwatching|bird watching)\b/, categories: ['Outdoors & Nature'], subCategories: ['Birdwatching'] },
  { test: /\b(garden tour|botanic)\b/, categories: ['Outdoors & Nature'], subCategories: ['Garden Tour'] },
  { test: /\b(stargazing|astronomy night)\b/, categories: ['Outdoors & Nature'], subCategories: ['Stargazing'] },
  { test: /\b(kayak|canoe|paddle)\b/, categories: ['Outdoors & Nature'], subCategories: ['Paddling'] },
  { test: /\bpark cleanup\b/, categories: ['Outdoors & Nature'], subCategories: ['Park Cleanup'] },

  // Food & Drink deliberately has no rules — eating/drinking alone isn't a
  // category here (see classify()'s doc comment). A bar/restaurant event
  // still gets categorized normally if it matches some OTHER rule (a book
  // club, a live-music night); a pure tasting/happy-hour/brunch/supper-club
  // event with no such hook now gets no category, which is the intended
  // outcome — see db/venue-quality.js and 20261007000000_remove_food_drink_category.sql.

  // Community & Culture
  { test: /\b(volunteer|volunteering)\b/, categories: ['Community & Culture'], subCategories: ['Volunteering'] },
  { test: /\b(cultural festival|heritage festival|heritage month)\b/, categories: ['Community & Culture'], subCategories: ['Cultural Festival'] },
  { test: /\b(parade|block party)\b/, categories: ['Community & Culture'], subCategories: ['Parade'] },
  { test: /\b(fundraiser|benefit (night|reading|concert|event|party))\b/, categories: ['Community & Culture'], subCategories: ['Fundraiser'] },
  { test: /\b(holiday party|anniversary (party|celebration)|(store|shop|bookstore)'?s? (birthday|anniversary))\b/, categories: ['Community & Culture'], subCategories: ['Celebration'] },
  // `civic(?!\s+club)`: Bossa Nova Civic Club is a Bushwick nightclub, and
  // its name rode along in every event's classification text.
  { test: /\b(town hall|community meeting|civic(?!\s+club))\b/, categories: ['Community & Culture'], subCategories: ['Civic'] },

  // Talks & Education
  { test: /\b(lecture|panel discussion|panel talk)\b/, categories: ['Talks & Education'], subCategories: ['Lecture'] },
  // `unless`: a pottery/sewing/figure-drawing workshop is an Arts & Crafts
  // event, not also a Talks & Education one — the generic word "workshop"
  // only counts when nothing more specific claimed the event.
  { test: /\b(workshop|seminar)\b/, categories: ['Talks & Education'], subCategories: ['Workshop'], unless: ['Arts & Crafts'] },
  { test: /\b(book club|author talk|book signing)\b/, categories: ['Talks & Education'], subCategories: ['Book Club'] },
  // Bookstore author programming (scrapers/genericurl via
  // config/bookstore-sources.json): launches, readings, conversations.
  { test: /\b(book launch|launch (party|event|celebration) for|author (event|reading|signing|conversation)|in conversation with|book (talk|reading|discussion|event)|poetry reading|reading (and|&) (signing|conversation|q ?& ?a|discussion)|reads from (her|his|their) (new )?(book|novel|memoir|collection)|(magazine|issue|zine|anthology) launch|poetry (circle|night|series|salon))\b|\b(reading|launch|signing) ?[|:]/, categories: ['Talks & Education'], subCategories: ['Author Event'] },
  { test: /\b(walking tour|guided tour|history tour)\b/, categories: ['Talks & Education'], subCategories: ['Tour'] },

  // Wellness — Active
  { test: /\b(run club|running club|5k|10k|fun run|yoga|pilates|fitness class|bootcamp|hiit|spin class|workout)\b/, categories: ['Wellness'], subCategories: ['Active'] },

  // Wellness — Mindfulness
  { test: /\b(meditation|mindfulness|sound bath|breathwork)\b/, categories: ['Wellness'], subCategories: ['Mindfulness'] },

  // Fashion
  { test: /\b(fashion show|runway show|fashion week)\b/, categories: ['Fashion'], subCategories: ['Fashion Show'] },
  { test: /\bdesigner pop-?up\b/, categories: ['Fashion'], subCategories: ['Designer Pop-Up'] },

  // Shopping
  { test: /\b(pop-?up shops?|vendor markets?|flea markets?|bazaars?|maker'?s markets?|night markets?|holiday markets?|(vinyl|record|artists?'?|makers?'?|zine|book) pop-?ups?|record fairs?)\b/, categories: ['Shopping'], subCategories: ['Market'] },
];

function buildClassificationText({ title, description, category, tags, venue_name } = {}) {
  return [title, description, category, ...(tags ?? []), venue_name]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

/**
 * Classify free-text event/venue fields into the controlled top-level
 * `categories` and freeform `sub_categories`. Pure function of its inputs.
 *
 * Deliberately no "Food & Drink" category: eating/drinking alone isn't a
 * reason to surface a place in this app. A bar hosting a book club is found
 * under Talks & Education (the book club is the real draw); a bar with no
 * hook beyond tasting/happy hour/brunch/supper club gets no category at all
 * — see 20261007000000_remove_food_drink_category.sql for the matching
 * schema/data change.
 *
 * `subCategoryHint`, when given, is added to sub_categories unconditionally
 * — it's a scraper-supplied signal (e.g. local-spots.js resolving an OSM
 * craft=pottery/shop=books tag to a specific sub-category), stronger and
 * more precise than anything the keyword RULES below could infer from free
 * text, so it isn't gated behind a regex match.
 *
 * `categoryHints`, when given, works the same way for top-level categories:
 * a scraper that *knows* something the text can't show (e.g.
 * residentadvisor.js: a 23:00 start on a club-listings site is Nightlife)
 * passes it here. Values outside CATEGORIES are dropped, since the DB CHECK
 * constraint would reject the whole row otherwise.
 *
 * `fallbackCategoryHints` are only applied when everything above produced
 * no category at all. For a source's *broad* labels that are right as a
 * last resort but too coarse to stack on top of a precise match — e.g.
 * Luma's "Arts & Culture" or Eventbrite's "Science & Technology": a Luma
 * film screening should land in Arts & Performance via RULES, not also in
 * Community & Culture just because Luma filed it under Arts & Culture.
 */
export function classify(fields) {
  const text = buildClassificationText(fields);
  const categories = new Set();
  const subCategories = new Set();

  const allRules = [...HARD_RULES, ...RULES];
  const applyRule = rule => {
    rule.categories.forEach(c => categories.add(c));
    rule.subCategories.forEach(s => subCategories.add(s));
  };
  for (const rule of allRules) {
    if (!rule.unless && rule.test.test(text)) applyRule(rule);
  }

  const rawCategory = String(fields?.category ?? '').toLowerCase().trim();
  const alias = CATEGORY_ALIASES[rawCategory];
  if (alias) categories.add(alias);
  if (MUSIC_GENRE_ALIASES.has(rawCategory)) categories.add('Music');

  for (const hint of fields?.categoryHints ?? []) {
    if (CATEGORIES.includes(hint)) categories.add(hint);
  }

  // Rules with `unless` run last, so they can see categories from every
  // other rule and from scraper hints (e.g. Eventbrite's Hobbies › DIY).
  for (const rule of allRules) {
    if (rule.unless && !rule.unless.some(c => categories.has(c)) && rule.test.test(text)) applyRule(rule);
  }

  if (!categories.size) {
    for (const hint of fields?.fallbackCategoryHints ?? []) {
      if (CATEGORIES.includes(hint)) categories.add(hint);
    }
  }

  // Venue-only rows (OSM/museum listings: a venue name, no event title)
  // whose source states what the place is: name keywords may refine that
  // (a gallery's "Exhibit"), but may not add other top-level categories.
  // "D&D Antique Gallery" (OSM shop=antiques) became Visual Arts & Museums
  // from the word "gallery", and "Games Workshop" became Talks & Education
  // from "workshop". The structured label is the better signal for a place.
  if (fields?.venueOnly) {
    const stated = new Set(fields?.categoryHints?.filter(h => CATEGORIES.includes(h)) ?? []);
    if (alias) stated.add(alias);
    if (stated.size) {
      for (const c of [...categories]) if (!stated.has(c)) categories.delete(c);
      for (const rule of allRules) {
        if (rule.categories.every(c => !stated.has(c))) rule.subCategories.forEach(s => subCategories.delete(s));
      }
    }
  }

  if (fields?.subCategoryHint) subCategories.add(fields.subCategoryHint);

  return { categories: [...categories], subCategories: [...subCategories] };
}
