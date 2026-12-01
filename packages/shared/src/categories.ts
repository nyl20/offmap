// The 12-value vocabulary below is copy-pasted verbatim (not retyped) from
// the CHECK constraints in
// supabase/migrations_archive/20260626000000_add_categories.sql
// (`events_categories_vocab` / `venues_categories_vocab`). Both `events` and
// `venues` rows are schema-enforced to only ever contain these values —
// treat this file as derived from the DB constraint, not the other way
// around, and keep it in sync if that migration ever changes.

export const CATEGORY_IDS = [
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
] as const;

export type OffmapCategory = (typeof CATEGORY_IDS)[number];

export type CategoryAccent = 'mint' | 'gold' | 'lavender' | 'coral';

export type CategoryMeta = {
  id: OffmapCategory;
  label: string;
  shortLabel: string;
  accent: CategoryAccent;
};

// Icon rendering is a web-specific concern (Phosphor React components) and
// deliberately doesn't live here — this package stays framework-agnostic.
// See apps/web/src/lib/icons.tsx for the id -> icon mapping.
//
// Accent assignment extrapolates from the two example category colors shown
// in the reference mockup (mint for music-adjacent culture, gold for
// food/community) across all 12 real categories — reasonable defaults, not
// a literal spec, adjust freely once real chips/pins are visible.
//
// No "Food & Drink" entry, deliberately — eating/drinking alone isn't a
// browsable category here; see scrapers/classify.js's doc comment.
export const CATEGORIES: CategoryMeta[] = [
  { id: 'Music', label: 'Music', shortLabel: 'Music', accent: 'mint' },
  { id: 'Nightlife', label: 'Nightlife', shortLabel: 'Nightlife', accent: 'coral' },
  { id: 'Visual Arts & Museums', label: 'Visual Arts & Museums', shortLabel: 'Museums', accent: 'mint' },
  { id: 'Arts & Crafts', label: 'Arts & Crafts', shortLabel: 'Crafts', accent: 'gold' },
  { id: 'Arts & Performance', label: 'Arts & Performance', shortLabel: 'Performance', accent: 'coral' },
  { id: 'Outdoors & Nature', label: 'Outdoors & Nature', shortLabel: 'Outdoors', accent: 'lavender' },
  { id: 'Community & Culture', label: 'Community & Culture', shortLabel: 'Community', accent: 'gold' },
  { id: 'Talks & Education', label: 'Talks & Education', shortLabel: 'Talks', accent: 'lavender' },
  { id: 'Wellness', label: 'Wellness', shortLabel: 'Wellness', accent: 'lavender' },
  { id: 'Fashion', label: 'Fashion', shortLabel: 'Fashion', accent: 'coral' },
  { id: 'Shopping', label: 'Shopping', shortLabel: 'Shopping', accent: 'gold' },
];

const CATEGORY_BY_ID = new Map(CATEGORIES.map((c) => [c.id, c]));

export function getCategoryMeta(id: string): CategoryMeta | undefined {
  return CATEGORY_BY_ID.get(id as OffmapCategory);
}

// Picks one category to represent a row that may carry several (an event
// can land in multiple categories at once, e.g. a sample sale hits both
// Fashion and Shopping) — first match against the canonical order above
// wins, so display stays deterministic.
export function primaryCategory(categories: string[]): CategoryMeta | undefined {
  for (const meta of CATEGORIES) {
    if (categories.includes(meta.id)) return meta;
  }
  return undefined;
}

// `sub_categories` is intentionally freeform (unlike the controlled
// `categories` vocabulary) — real values are sparse and activity-type, not a
// fixed taxonomy (see scrapers/classify.js RULES). This just collects
// whatever's actually present across a set of events/venues, alphabetized.
export function deriveSubcategories(lists: string[][]): string[] {
  const set = new Set<string>();
  for (const list of lists) {
    for (const sub of list) set.add(sub);
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

// Reverse lookup for every subcategory a rule ties to a specific category —
// mirrors scrapers/classify.js's HARD_RULES/RULES and scrapers/local-spots.js's
// OSM-tag dicts (CRAFT_STUDIO_SUBCATEGORY, CRAFT_RETAIL_SUBCATEGORY,
// SHOP_SUBCATEGORY). Keep in sync if those change.
//
// Why this exists: `venues.sub_categories` is a flat array that a venue
// accumulates across every event it's ever hosted (upsert_venue unions old
// and new arrays — see 20260626000000_add_categories.sql), with no stored
// link back to which category each entry came from. A venue that's hosted
// both a yoga class (Wellness/Active) and a craft fair (Arts & Crafts/Craft
// Fair) ends up with categories ['Wellness','Arts & Crafts'] and
// sub_categories ['Active','Craft Fair'] on one row — filtering that row
// into the Wellness category correctly (categories.includes('Wellness'))
// still drags 'Craft Fair' along for the ride, since deriveSubcategories has
// no way to know it belongs to a different category. This table lets
// deriveSubcategoriesForCategory drop a known subcategory when it isn't
// actually associated with the category being filtered on.
//
// A subcategory absent from this table (e.g. a freeform LLM-derived
// subCategoryHint from the Instagram/TikTok scrapers — see
// scrapers/tiktok/parseEvent.js — that isn't tied to a specific RULES entry)
// is passed through unfiltered rather than dropped, since we have no basis
// to say it doesn't belong.
const SUBCATEGORY_CATEGORIES: Record<string, OffmapCategory[]> = {
  'Live Music': ['Music'],
  Festival: ['Music'],
  'Club Night': ['Nightlife'],
  'Bar Crawl': ['Nightlife'],
  Exhibit: ['Visual Arts & Museums'],
  'Craft Fair': ['Arts & Crafts'],
  Pottery: ['Arts & Crafts'],
  Weaving: ['Arts & Crafts'],
  'Fiber Arts': ['Arts & Crafts'],
  'Paint & Sip': ['Arts & Crafts'],
  'Jewelry Making': ['Arts & Crafts'],
  Theater: ['Arts & Performance'],
  Comedy: ['Arts & Performance'],
  Drag: ['Arts & Performance'],
  Dance: ['Arts & Performance'],
  Burlesque: ['Arts & Performance'],
  'Spoken Word': ['Arts & Performance'],
  Film: ['Arts & Performance'],
  Hiking: ['Outdoors & Nature'],
  Birdwatching: ['Outdoors & Nature'],
  'Garden Tour': ['Outdoors & Nature'],
  Stargazing: ['Outdoors & Nature'],
  Paddling: ['Outdoors & Nature'],
  'Park Cleanup': ['Outdoors & Nature'],
  Volunteering: ['Community & Culture'],
  'Cultural Festival': ['Community & Culture'],
  Parade: ['Community & Culture'],
  Civic: ['Community & Culture'],
  Lecture: ['Talks & Education'],
  Workshop: ['Talks & Education'],
  'Book Club': ['Talks & Education'],
  Tour: ['Talks & Education'],
  Active: ['Wellness'],
  Mindfulness: ['Wellness'],
  'Fashion Show': ['Fashion'],
  'Designer Pop-Up': ['Fashion'],
  'Sample Sale': ['Fashion', 'Shopping'],
  Market: ['Shopping'],
  'Farmers Market': ['Shopping'],
  // scrapers/local-spots.js OSM-tag hints (all route to Shopping except
  // Pottery/Weaving above, which route to Arts & Crafts)
  Jewelry: ['Shopping'],
  Sculpture: ['Shopping'],
  Printing: ['Shopping'],
  'Second-Hand': ['Shopping'],
  'Charity Shop': ['Shopping'],
  Vintage: ['Shopping'],
  Antiques: ['Shopping'],
  Books: ['Shopping'],
};

// Like deriveSubcategories, but drops any subcategory known (via
// SUBCATEGORY_CATEGORIES) to belong to a different category than the one
// being filtered on — use this whenever a single category is selected, so
// e.g. selecting Wellness doesn't surface 'Craft Fair' just because the same
// venue also hosted something Arts & Crafts.
export function deriveSubcategoriesForCategory(category: OffmapCategory, lists: string[][]): string[] {
  const set = new Set<string>();
  for (const list of lists) {
    for (const sub of list) {
      const owners = SUBCATEGORY_CATEGORIES[sub];
      if (owners && !owners.includes(category)) continue;
      set.add(sub);
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}
