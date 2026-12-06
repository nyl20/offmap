// Shared Gemini category classifier for venues (pipelines/reclassify-venues.js)
// and events the keyword rules couldn't place
// (pipelines/classify-uncategorized-events.js).
//
// Same @google/genai + responseSchema pattern as
// scrapers/genericurl/extract/llmSmall.js. Uses gemini-flash-latest (not
// lite): these calls decide what a venue *is* on the map, and the whole
// venue table is ~2K calls, so accuracy matters far more than per-call cost.

import { GoogleGenAI, Type } from '@google/genai';
import { CATEGORIES } from '../scrapers/classify.js';

const MODEL = 'gemini-flash-latest';
// Bump when the prompt/schema changes so cached results are recomputed.
export const PROMPT_VERSION = 'v1';

let _ai = null;
function ai() {
  if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is required');
  _ai ??= new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  return _ai;
}

// Sub-categories that belong to a specific category. Mirrors
// SUBCATEGORY_CATEGORIES in packages/shared/src/categories.ts — keep in sync.
export const SUBCATEGORY_CATEGORIES = {
  'Live Music': ['Music'], Festival: ['Music'], 'DJ Set': ['Music'],
  'Club Night': ['Nightlife'], 'Bar Crawl': ['Nightlife'],
  Exhibit: ['Visual Arts & Museums'],
  'Craft Fair': ['Arts & Crafts'], Pottery: ['Arts & Crafts'], Weaving: ['Arts & Crafts'],
  'Fiber Arts': ['Arts & Crafts'], 'Paint & Sip': ['Arts & Crafts'], 'Jewelry Making': ['Arts & Crafts'],
  Theater: ['Arts & Performance'], Comedy: ['Arts & Performance'], Drag: ['Arts & Performance'],
  Dance: ['Arts & Performance'], Burlesque: ['Arts & Performance'], 'Spoken Word': ['Arts & Performance'],
  Film: ['Arts & Performance'],
  Hiking: ['Outdoors & Nature'], Birdwatching: ['Outdoors & Nature'], 'Garden Tour': ['Outdoors & Nature'],
  Stargazing: ['Outdoors & Nature'], Paddling: ['Outdoors & Nature'], 'Park Cleanup': ['Outdoors & Nature'],
  Volunteering: ['Community & Culture'], 'Cultural Festival': ['Community & Culture'],
  Parade: ['Community & Culture'], Civic: ['Community & Culture'],
  Lecture: ['Talks & Education'], Workshop: ['Talks & Education'], 'Book Club': ['Talks & Education'],
  Tour: ['Talks & Education'],
  Active: ['Wellness'], Mindfulness: ['Wellness'],
  'Fashion Show': ['Fashion'], 'Designer Pop-Up': ['Fashion'], 'Sample Sale': ['Fashion', 'Shopping'],
  Market: ['Shopping'], 'Farmers Market': ['Shopping'], Jewelry: ['Shopping'], Sculpture: ['Shopping'],
  Printing: ['Shopping'], 'Second-Hand': ['Shopping'], 'Charity Shop': ['Shopping'], Vintage: ['Shopping'],
  Antiques: ['Shopping'], Books: ['Shopping'],
};
const SUBCATEGORIES = Object.keys(SUBCATEGORY_CATEGORIES);

const CATEGORY_GUIDE = `Categories (use these exact strings):
- Visual Arts & Museums: museums, art galleries and exhibition spaces whose MAIN purpose is showing art/collections.
- Shopping: stores, boutiques, bookstores, vintage/thrift, markets. A store that also has a small gallery wall or cafe is still Shopping.
- Fashion: clothing/fashion-focused boutiques and designers, fashion shows, sample sales (usually alongside Shopping).
- Music: concert venues, live-music bars, record-focused spaces, DJ/club music events.
- Nightlife: nightclubs, dance clubs, late-night parties and bars known for nightlife.
- Arts & Crafts: places where visitors MAKE things hands-on — pottery/ceramics studios, craft workshops, paint-and-sip, fiber arts, cultural craft classes.
- Arts & Performance: theaters, comedy clubs, cinemas, dance/performance venues.
- Outdoors & Nature: parks, gardens, nature preserves, outdoor activities.
- Community & Culture: cultural centers, community organizations, heritage/identity-focused spaces, civic events, festivals.
- Talks & Education: lectures, libraries, classes/workshops that are about learning rather than making, tours.
- Wellness: fitness, yoga, meditation, sound baths, spas with classes.`;

const VENUE_SYSTEM = `You categorize places for a map app that helps people discover things to do in a city.
Decide what a visitor would primarily GO THERE FOR, based on the venue's own website and description — not
on a single event it once hosted, and not on the venue's name alone when the website says otherwise.

${CATEGORY_GUIDE}

Rules:
- primary_category: the single best category, or "None" if the place is not a destination in any category
  (e.g. a restaurant, office, service business, residential building).
- secondary_categories: 0-2 more categories ONLY if they are a genuine, substantial part of the place. Prefer fewer.
- sub_categories: 0-2 values from the allowed list that clearly apply to the chosen categories; usually empty.
- evidence_quote: copy a SHORT verbatim phrase (3-15 words) from the provided evidence that best supports primary_category. Must be an exact substring.
- confidence: 0-1. Use >= 0.85 only when the website/description clearly states what the place is.

Examples:
- "SEED Brklyn | Cafe, Boutique and Immersive art gallery", nav: Footwear, Outerwear, Accessories, Shop → primary Shopping, secondary [Fashion].
- A "Japanese cultural house" whose pages list sumi-e, kumiko, mizuhiki, ikebana classes → primary Arts & Crafts, secondary [Community & Culture].`;

const VENUE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    primary_category:     { type: Type.STRING, enum: [...CATEGORIES, 'None'] },
    secondary_categories: { type: Type.ARRAY, items: { type: Type.STRING, enum: CATEGORIES } },
    sub_categories:       { type: Type.ARRAY, items: { type: Type.STRING, enum: SUBCATEGORIES } },
    confidence:           { type: Type.NUMBER },
    evidence_quote:       { type: Type.STRING },
    reason:               { type: Type.STRING },
  },
  required: ['primary_category', 'secondary_categories', 'sub_categories', 'confidence', 'evidence_quote', 'reason'],
  propertyOrdering: ['reason', 'primary_category', 'secondary_categories', 'sub_categories', 'evidence_quote', 'confidence'],
};

// Drop anything outside the vocabulary and any sub-category that doesn't
// belong to a chosen category — the DB CHECK constraint rejects the former,
// and the latter would leak into the wrong category's filter chips.
function sanitize({ categories, sub_categories }) {
  const cats = [...new Set(categories)].filter(c => CATEGORIES.includes(c));
  const subs = [...new Set(sub_categories ?? [])]
    .filter(s => (SUBCATEGORY_CATEGORIES[s] ?? []).some(c => cats.includes(c)));
  return { categories: cats, sub_categories: subs };
}

const squash = s => String(s ?? '').toLowerCase().replace(/[\s ]+/g, ' ').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').trim();

/**
 * @param {{ name: string, evidenceText: string }} input  evidenceText is the
 *   full labeled evidence block (see db/reclassify-venues.js buildEvidence).
 * @returns {Promise<{primary_category: string|null, categories: string[], sub_categories: string[],
 *   confidence: number, evidence_quote: string, quote_verified: boolean, reason: string}>}
 */
export async function classifyVenueWithLLM({ name, evidenceText }) {
  const response = await ai().models.generateContent({
    model: MODEL,
    config: {
      systemInstruction: VENUE_SYSTEM,
      responseMimeType: 'application/json',
      responseSchema: VENUE_SCHEMA,
      maxOutputTokens: 1024,
      temperature: 0,
    },
    contents: `Venue: ${name}\n\n${evidenceText}`,
  });
  const parsed = JSON.parse(response.text);
  const primary = CATEGORIES.includes(parsed.primary_category) ? parsed.primary_category : null;
  const ordered = primary
    ? [primary, ...(parsed.secondary_categories ?? []).filter(c => c !== primary).slice(0, 2)]
    : [];
  const { categories, sub_categories } = sanitize({ categories: ordered, sub_categories: parsed.sub_categories });
  const quote = String(parsed.evidence_quote ?? '').trim();
  return {
    primary_category: primary,
    categories,
    sub_categories,
    confidence: Math.max(0, Math.min(1, Number(parsed.confidence) || 0)),
    evidence_quote: quote,
    // The model must quote the evidence it was given; a quote that isn't
    // really there means the answer may be invented, so it can't auto-apply.
    quote_verified: quote.length >= 3 && squash(evidenceText).includes(squash(quote)),
    reason: String(parsed.reason ?? ''),
  };
}

const EVENT_SYSTEM = `You categorize event listings for a map app that helps people discover things to do in a city.
For each event, choose 1-2 categories that describe what attendees actually do there, or [] if none fits
(e.g. a pure dinner/brunch/happy hour with no other draw, a networking mixer, a private/admin listing).

${CATEGORY_GUIDE}

sub_categories: 0-2 values from the allowed list that clearly apply; usually empty.
confidence: 0-1 for how sure you are of the categories.
Return one result per input event, with the same id.`;

const EVENTS_SCHEMA = {
  type: Type.ARRAY,
  items: {
    type: Type.OBJECT,
    properties: {
      id:             { type: Type.INTEGER },
      categories:     { type: Type.ARRAY, items: { type: Type.STRING, enum: CATEGORIES } },
      sub_categories: { type: Type.ARRAY, items: { type: Type.STRING, enum: SUBCATEGORIES } },
      confidence:     { type: Type.NUMBER },
    },
    required: ['id', 'categories', 'sub_categories', 'confidence'],
  },
};

/**
 * @param {Array<{id:number,title:string,description?:string,venue_name?:string,tags?:string[]}>} events  ≤ ~25
 * @returns {Promise<Map<number,{categories:string[],sub_categories:string[],confidence:number}>>}
 */
export async function classifyEventsWithLLM(events) {
  const payload = events.map(e => ({
    id: e.id,
    title: e.title,
    description: (e.description ?? '').replace(/\s+/g, ' ').slice(0, 600),
    venue: e.venue_name ?? '',
    tags: (e.tags ?? []).slice(0, 8),
  }));
  const response = await ai().models.generateContent({
    model: MODEL,
    config: {
      systemInstruction: EVENT_SYSTEM,
      responseMimeType: 'application/json',
      responseSchema: EVENTS_SCHEMA,
      maxOutputTokens: 4096,
      temperature: 0,
    },
    contents: JSON.stringify(payload),
  });
  const out = new Map();
  const wanted = new Set(events.map(e => e.id));
  for (const r of JSON.parse(response.text)) {
    if (!wanted.has(r.id)) continue;
    const { categories, sub_categories } = sanitize({ categories: (r.categories ?? []).slice(0, 2), sub_categories: r.sub_categories });
    out.set(r.id, { categories, sub_categories, confidence: Math.max(0, Math.min(1, Number(r.confidence) || 0)) });
  }
  return out;
}
