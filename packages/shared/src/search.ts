import type { OffmapCategory } from './categories';

// "Close enough" search: what a user types is rarely the exact word stored on
// a row. Three layers bridge the gap, shared by the Postgres RPCs
// (search_venues / search_events, see
// supabase/migrations/20261215000000_search_vectors_and_rpcs.sql) and the
// client-side Discover filter (apps/web/src/lib/text-search.ts):
//
//   1. normalizeQuery — case, accents, punctuation ("Café" = "cafe",
//      "pop-up" = "pop up", "Macy's" = "macys").
//   2. stemToken — singular/plural ("libraries" = "library"). The RPCs use
//      Postgres's English stemmer instead; this is the client-side twin.
//   3. SEARCH_INTENTS — synonyms and descriptions ("old clothes" → thrift /
//      vintage / second-hand shops, "books" → bookstores + libraries).
//
// The query is split into *units*: each recognized intent phrase is one unit,
// and every leftover word is its own unit. A row must satisfy EVERY unit, and
// a unit is satisfied by its literal text OR any of its expansions. So
// "vintage brooklyn" means (vintage-ish) AND (brooklyn), not "anything
// vintage anywhere".

export type SearchIntent = {
  /** Phrases that trigger this intent, written normalized (lowercase, no
   * punctuation). Plurals don't need listing — triggers are compared after
   * stemming, so "bookstore" also catches "bookstores". */
  triggers: string[];
  /** Extra words/phrases a matching row's text may contain instead. */
  terms?: string[];
  /** venues/events.sub_categories values that count as a match. */
  subCategories?: string[];
  /** Whole categories that count as a match. Only use when the query names
   * the category itself ("museums", "nightlife") — mapping a narrow query
   * like "books" to Talks & Education would pull in every lecture. */
  categories?: OffmapCategory[];
};

// Edit freely — this is data, not logic. New phrasings are one-line changes
// and need no migration. Sub-category names must match the stored values
// (see SUBCATEGORY_CATEGORIES in ./categories.ts and scrapers/classify.js).
export const SEARCH_INTENTS: SearchIntent[] = [
  // ── Descriptions of a kind of place ───────────────────────────────────────
  {
    triggers: ['old clothes', 'used clothes', 'used clothing', 'secondhand', 'second hand', 'thrift', 'thrifting', 'thrift store', 'thrift shop', 'consignment', 'resale', 'preloved', 'pre loved'],
    terms: ['thrift', 'vintage', 'consignment', 'secondhand', 'second hand', 'resale'],
    subCategories: ['Second-Hand', 'Charity Shop', 'Vintage'],
  },
  {
    triggers: ['vintage'],
    terms: ['vintage', 'thrift', 'antique'],
    subCategories: ['Vintage', 'Second-Hand', 'Antiques'],
  },
  {
    triggers: ['antique', 'antiques'],
    terms: ['antique', 'vintage'],
    subCategories: ['Antiques'],
  },
  {
    triggers: ['book', 'books', 'reading', 'somewhere to read', 'place to read', 'bookstore', 'book store', 'bookshop', 'book shop', 'used books'],
    terms: ['bookstore', 'bookshop', 'books', 'library', 'author', 'reading'],
    // Only the store-type sub-category: a venue's sub_categories accumulate
    // from every event it ever hosted, so 'Book Club' / 'Author Event' would
    // pull in any bar that once ran a book club. Those events still match on
    // their text ("book", "author").
    subCategories: ['Books'],
  },
  {
    triggers: ['library', 'libraries'],
    terms: ['library'],
  },
  {
    triggers: ['book club', 'reading group'],
    terms: ['book club', 'reading group'],
    subCategories: ['Book Club'],
  },
  {
    triggers: ['author', 'author talk', 'book signing', 'book launch', 'book reading'],
    terms: ['author', 'book signing', 'book launch'],
    subCategories: ['Author Event'],
  },
  {
    triggers: ['record store', 'record shop', 'records', 'vinyl'],
    terms: ['record', 'vinyl'],
  },
  {
    triggers: ['popup', 'pop up', 'pop ups'],
    terms: ['pop up', 'popup'],
    subCategories: ['Designer Pop-Up'],
  },
  {
    triggers: ['sample sale', 'designer sale'],
    terms: ['sample sale'],
    subCategories: ['Sample Sale', 'Designer Pop-Up'],
  },
  {
    triggers: ['jewelry', 'jewellery', 'jewelry making'],
    terms: ['jewelry', 'jewellery'],
    subCategories: ['Jewelry', 'Jewelry Making'],
  },

  // ── Synonyms for a kind of event ──────────────────────────────────────────
  {
    triggers: ['gig', 'concert', 'live music', 'band', 'bands', 'jazz', 'live band'],
    terms: ['concert', 'live music', 'band'],
    subCategories: ['Live Music', 'Music'],
  },
  {
    triggers: ['dancing', 'dance party', 'club', 'clubbing', 'rave', 'dj', 'djs', 'party'],
    terms: ['dj', 'dance party', 'rave', 'club night'],
    subCategories: ['Club Night', 'DJ Set', 'Dance'],
  },
  {
    triggers: ['comedy', 'standup', 'stand up', 'stand up comedy', 'comedy club', 'comedy show', 'improv', 'funny'],
    terms: ['comedy', 'stand up', 'standup', 'improv'],
    subCategories: ['Comedy'],
  },
  {
    triggers: ['movie', 'cinema', 'screening', 'film', 'films'],
    terms: ['film', 'movie', 'screening', 'cinema'],
    subCategories: ['Film'],
  },
  {
    triggers: ['theater', 'theatre', 'play', 'plays', 'musical', 'broadway'],
    terms: ['theater', 'theatre', 'musical'],
    subCategories: ['Theater'],
  },
  {
    triggers: ['exhibit', 'exhibition', 'exhibitions', 'art show'],
    terms: ['gallery', 'exhibition', 'exhibit'],
    subCategories: ['Exhibit'],
  },
  {
    // Not the 'Exhibit' sub-category: every museum that ever hosted a show
    // carries it, so "galleries" would return every museum. Galleries whose
    // name lacks the word usually say it in their description, which the
    // search_venues RPC searches.
    triggers: ['gallery', 'galleries', 'art gallery'],
    terms: ['gallery', 'galerie', 'art space', 'exhibition'],
  },
  {
    triggers: ['poetry', 'poem', 'open mic', 'spoken word', 'slam'],
    terms: ['poetry', 'open mic', 'spoken word'],
    subCategories: ['Spoken Word'],
  },
  {
    triggers: ['yoga', 'meditation', 'meditate', 'pilates', 'workout', 'fitness', 'exercise', 'run club', 'running', 'sound bath'],
    terms: ['yoga', 'meditation', 'pilates', 'fitness', 'run club', 'sound bath'],
    subCategories: ['Active', 'Mindfulness'],
  },
  {
    triggers: ['hike', 'hiking', 'trail', 'nature walk', 'walk'],
    terms: ['hike', 'trail', 'nature walk'],
    subCategories: ['Hiking'],
  },
  {
    triggers: ['plants', 'plant', 'garden', 'gardening', 'botanical', 'flowers'],
    terms: ['garden', 'botanical', 'plant'],
    subCategories: ['Garden Tour'],
  },
  {
    triggers: ['astronomy', 'telescope', 'stargazing', 'stars', 'planetarium'],
    terms: ['astronomy', 'telescope', 'stargazing', 'planetarium'],
    subCategories: ['Stargazing'],
  },
  {
    triggers: ['kayak', 'kayaking', 'canoe', 'paddle', 'boating'],
    terms: ['kayak', 'canoe', 'paddle'],
    subCategories: ['Paddling'],
  },
  {
    triggers: ['ceramics', 'pottery', 'clay', 'wheel throwing'],
    terms: ['ceramic', 'pottery', 'clay'],
    subCategories: ['Pottery'],
  },
  {
    triggers: ['crafts', 'craft', 'diy', 'make something', 'knitting', 'sewing', 'embroidery'],
    terms: ['craft', 'diy', 'workshop', 'knitting', 'sewing'],
    subCategories: ['Craft Workshop', 'Craft Fair', 'Jewelry Making', 'Fiber Arts', 'Weaving'],
  },
  {
    triggers: ['paint and sip', 'paint sip', 'painting class', 'drawing', 'sketching', 'figure drawing'],
    terms: ['paint', 'drawing', 'sketch'],
    subCategories: ['Paint & Sip', 'Drawing'],
  },
  {
    triggers: ['flea market', 'flea', 'farmers market', 'greenmarket', 'market', 'makers market', 'bazaar'],
    terms: ['market', 'flea', 'bazaar'],
    subCategories: ['Market', 'Farmers Market', 'Craft Fair'],
  },
  {
    triggers: ['volunteer', 'volunteering', 'cleanup', 'clean up', 'give back'],
    terms: ['volunteer', 'cleanup', 'clean up'],
    subCategories: ['Volunteering', 'Park Cleanup'],
  },
  {
    triggers: ['lecture', 'talk', 'talks', 'panel', 'class', 'classes', 'workshop'],
    terms: ['lecture', 'talk', 'panel', 'class'],
    subCategories: ['Lecture', 'Workshop'],
  },
  {
    triggers: ['tour', 'walking tour', 'guided tour'],
    terms: ['tour'],
    subCategories: ['Tour'],
  },
  {
    triggers: ['drag', 'drag show', 'burlesque', 'cabaret'],
    terms: ['drag', 'burlesque', 'cabaret'],
    subCategories: ['Drag', 'Burlesque'],
  },

  // ── Whole categories, when the query names one ───────────────────────────
  { triggers: ['museum', 'museums', 'art', 'arts'], categories: ['Visual Arts & Museums'] },
  { triggers: ['music'], categories: ['Music'] },
  { triggers: ['nightlife', 'night out', 'bars', 'bar'], terms: ['bar'], categories: ['Nightlife'] },
  { triggers: ['wellness', 'self care'], categories: ['Wellness'] },
  { triggers: ['outdoors', 'outdoor', 'outside', 'nature', 'parks', 'park'], terms: ['park'], categories: ['Outdoors & Nature'] },
  { triggers: ['shopping', 'shops', 'stores'], categories: ['Shopping'] },
  { triggers: ['fashion', 'clothes', 'clothing', 'boutique'], terms: ['boutique', 'clothing'], categories: ['Fashion'] },
  { triggers: ['education', 'learn', 'learning'], categories: ['Talks & Education'] },
  { triggers: ['performance', 'performances', 'performing arts'], categories: ['Arts & Performance'] },
  { triggers: ['community', 'culture', 'cultural'], categories: ['Community & Culture'] },

  // ── Nicknames and abbreviations ───────────────────────────────────────────
  { triggers: ['the met', 'met museum', 'the met museum'], terms: ['metropolitan museum'] },
  { triggers: ['moma'], terms: ['museum of modern art', 'moma'] },
  { triggers: ['bam'], terms: ['brooklyn academy of music', 'bam'] },
  { triggers: ['nypl'], terms: ['new york public library', 'nypl'] },
  { triggers: ['bpl'], terms: ['brooklyn public library', 'bpl'] },
  { triggers: ['qpl'], terms: ['queens public library', 'qpl'] },
  { triggers: ['les', 'lower east side'], terms: ['lower east side'] },
  { triggers: ['ues', 'upper east side'], terms: ['upper east side'] },
  { triggers: ['uws', 'upper west side'], terms: ['upper west side'] },
  { triggers: ['billyburg', 'wburg', 'williamsburg'], terms: ['williamsburg'] },
  { triggers: ['bk'], terms: ['brooklyn'] },
];

export type SearchUnit = {
  /** The words of the query this unit covers, normalized. */
  text: string;
  terms: string[];
  categories: string[];
  subCategories: string[];
};

export type SearchExpansion = {
  /** The whole query, normalized. */
  text: string;
  units: SearchUnit[];
};

/** Lowercase, strip accents and apostrophes, turn every other run of
 * punctuation into one space. */
export function normalizeQuery(q: string): string {
  return q
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** A deliberately crude English stemmer, Porter-style, so a word's singular
 * and plural share one stem and a half-typed word is still a prefix of it.
 * Both sides of a client-side match are stemmed with it:
 *   library / libraries → "librari"   (-ies → -i, consonant + y → i)
 *   movie / movies      → "movi"      (final -e dropped)
 *   class / classes → "class", box / boxes → "box", museum / museums → "museum"
 * Its stems aren't real words, and they don't need to be. */
export function stemToken(t: string): string {
  let s = t;
  if (s.length >= 5 && s.endsWith('ies')) s = s.slice(0, -2);
  else if (s.endsWith('sses')) s = s.slice(0, -2);
  else if (s.length >= 5 && /(x|ch|sh|z)es$/.test(s)) s = s.slice(0, -2);
  else if (s.length >= 4 && s.endsWith('s') && !/[sui]s$/.test(s)) s = s.slice(0, -1);
  if (s.length >= 4 && /[^aeiou]y$/.test(s)) s = `${s.slice(0, -1)}i`;
  if (s.length >= 5 && s.endsWith('e')) s = s.slice(0, -1);
  return s;
}

/** Normalize, then stem every word — the form both sides of a client-side
 * match are compared in. */
export function stemText(text: string): string {
  return normalizeQuery(text).split(' ').filter(Boolean).map(stemToken).join(' ');
}

// Words that describe *what kind of result* rather than *what it's about* —
// "pottery class", "vintage shops", "jazz near me", "things to do in
// brooklyn". A unit made only of these is dropped when the query has any
// other unit; otherwise "pottery class" would require the literal word
// "class" and miss every pottery studio. Alone ("classes") it still counts.
const FILLER_WORDS = new Set(
  [
    'a', 'an', 'the', 'and', 'or', 'to', 'do', 'in', 'at', 'on', 'for', 'with', 'of', 'by', 'near', 'me', 'my',
    'nearby', 'around', 'some', 'any', 'good', 'best', 'great', 'fun', 'cool', 'cheap', 'local', 'new',
    'event', 'events', 'thing', 'things', 'place', 'places', 'spot', 'spots', 'stuff', 'activity', 'activities',
    'today', 'tonight', 'weekend', 'this', 'nyc', 'class', 'classes', 'workshop', 'workshops', 'lesson', 'lessons',
    'shop', 'shops', 'store', 'stores', 'studio', 'studios', 'venue', 'venues', 'show', 'shows',
    // Postgres's English stop words the RPCs ignore anyway — dropped here
    // too so Discover's client-side match agrees with them.
    'about', 'all', 'am', 'are', 'be', 'from', 'get', 'go', 'going', 'here', 'how', 'i', 'im', 'into', 'is',
    'it', 'like', 'that', 'there', 'want', 'what', 'when', 'where', 'which', 'who', 'see', 'visit',
  ].map(stemToken)
);

type CompiledTrigger = { words: string[]; intent: SearchIntent };

// Longest triggers first, so "book club" wins over "book" and "club", and
// "stand up comedy" over "comedy".
const COMPILED_TRIGGERS: CompiledTrigger[] = SEARCH_INTENTS.flatMap((intent) =>
  intent.triggers.map((t) => ({ words: stemText(t).split(' '), intent }))
).sort((a, b) => b.words.length - a.words.length);

function mergeIntoUnit(unit: SearchUnit, intent: SearchIntent) {
  for (const t of intent.terms ?? []) if (!unit.terms.includes(t)) unit.terms.push(t);
  for (const c of intent.categories ?? []) if (!unit.categories.includes(c)) unit.categories.push(c);
  for (const s of intent.subCategories ?? []) if (!unit.subCategories.includes(s)) unit.subCategories.push(s);
}

/** Splits a query into units (see the header comment) and attaches each
 * recognized phrase's synonyms. Pure and deterministic. */
export function expandQuery(q: string): SearchExpansion {
  const text = normalizeQuery(q);
  const words = text.split(' ').filter(Boolean);
  const stems = words.map(stemToken);
  const units: (SearchUnit | null)[] = words.map(() => null);
  const consumed = new Array<boolean>(words.length).fill(false);

  for (const { words: tw, intent } of COMPILED_TRIGGERS) {
    for (let i = 0; i + tw.length <= stems.length; i++) {
      let hit = true;
      for (let j = 0; j < tw.length; j++) {
        if (consumed[i + j] || stems[i + j] !== tw[j]) {
          hit = false;
          break;
        }
      }
      if (!hit) continue;
      const unit: SearchUnit = {
        text: words.slice(i, i + tw.length).join(' '),
        terms: [],
        categories: [],
        subCategories: [],
      };
      // Every intent sharing this exact phrase contributes ("books" is in
      // both the bookstore and the library-ish lists, say).
      for (const other of COMPILED_TRIGGERS) {
        if (other.words.join(' ') === tw.join(' ')) mergeIntoUnit(unit, other.intent);
      }
      for (let j = 0; j < tw.length; j++) consumed[i + j] = true;
      units[i] = unit;
    }
  }

  const all: SearchUnit[] = [];
  for (let i = 0; i < words.length; i++) {
    if (units[i]) all.push(units[i]!);
    else if (!consumed[i]) all.push({ text: words[i], terms: [], categories: [], subCategories: [] });
  }
  const isFiller = (u: SearchUnit) => u.text.split(' ').every((w) => FILLER_WORDS.has(stemToken(w)));
  const meaningful = all.filter((u) => !isFiller(u));
  if (meaningful.length > 0) return { text, units: meaningful };
  // All filler. Keep the ones that are intents in their own right
  // ("classes", "shops"); "things to do" ends up with no units, which means
  // "match everything" — a browse, not an empty page.
  const hasExpansion = (u: SearchUnit) => u.terms.length + u.categories.length + u.subCategories.length > 0;
  return { text, units: all.filter(hasExpansion) };
}

/** Client-side twin of the RPCs' matching rule, for lists already in memory
 * (Discover's venue pins). `haystack` is the row's free text; `categories` /
 * `subCategories` are its classified arrays. */
type CompiledUnit = { ownWords: string[]; terms: string[]; categories: string[]; subCategories: string[] };

// Discover runs matchesExpansion over every venue on each keystroke, so the
// query side is stemmed once per expansion, not once per row.
const compiledExpansions = new WeakMap<SearchExpansion, CompiledUnit[]>();

function compileExpansion(expansion: SearchExpansion): CompiledUnit[] {
  let compiled = compiledExpansions.get(expansion);
  if (!compiled) {
    compiled = expansion.units.map((unit) => ({
      ownWords: stemText(unit.text).split(' ').filter(Boolean).map((w) => ` ${w}`),
      terms: unit.terms.map((t) => ` ${stemText(t)}`),
      categories: unit.categories,
      subCategories: unit.subCategories,
    }));
    compiledExpansions.set(expansion, compiled);
  }
  return compiled;
}

export function matchesExpansion(
  haystack: string,
  row: { categories?: readonly string[] | null; subCategories?: readonly string[] | null },
  expansion: SearchExpansion
): boolean {
  if (expansion.units.length === 0) return true;
  const units = compileExpansion(expansion);
  const hay = ` ${stemText(haystack)} `;
  const cats = row.categories ?? [];
  const subs = row.subCategories ?? [];
  return units.every(
    (unit) =>
      // Every word of the unit's own text, each at the start of some word
      // (any order; a prefix is fine, so "met" finds "metropolitan")…
      (unit.ownWords.length > 0 && unit.ownWords.every((w) => hay.includes(w))) ||
      // …or any synonym phrase at a word start, or a shared category.
      unit.terms.some((t) => hay.includes(t)) ||
      unit.categories.some((c) => cats.includes(c)) ||
      unit.subCategories.some((s) => subs.includes(s))
  );
}
