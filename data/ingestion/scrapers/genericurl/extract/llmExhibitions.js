// Exhibition extraction for event_sources rows with content_kind =
// 'exhibitions' (museum/gallery "Exhibitions" / "On view" pages).
//
// A separate prompt from llmSmall.js/llmLarge.js because exhibition
// listings break two of that prompt's assumptions: a show is a date RANGE,
// often printed as only a closing date ("Through May 10, 2027"), and the
// general prompt's "only events with a clear specific date" rule drops
// exactly those. Same vendor/client as the other tiers (Gemini via
// @google/genai, GEMINI_API_KEY), on gemini-flash-latest rather than the
// lite model: it's one call per source per changed page (the content-hash
// short-circuit skips unchanged pages), so accuracy matters more than the
// per-call price here.
//
// Reads trimAnnotatedText() output, so each show can come back with its own
// detail_url and image_url. Returns raw model fields only; turning them into
// event rows (timezone-correct boundaries, URL checks, market filtering)
// happens in genericurl/exhibitionRows.js.

import { GoogleGenAI, Type } from '@google/genai';
import { generateWithRetry } from './geminiRetry.js';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const MARKET_LABEL = {
  nyc: 'New York City (Manhattan, Brooklyn, Queens, the Bronx, Staten Island)',
  'metro-detroit': 'Metro Detroit, Michigan (Detroit, Ann Arbor, Bloomfield Hills, and nearby suburbs)',
};

function systemInstruction({ today, market, venueName }) {
  return `You extract art EXHIBITIONS from the text of a museum or gallery website, for a map of things to do.

Today is ${today}. Only include exhibitions that are physically on view in ${MARKET_LABEL[market] ?? market}${venueName ? ` (the site belongs to: ${venueName})` : ''}.

The text keeps each listing's links and images inline as [link: URL] and [img: URL] markers, usually right before or after the listing they belong to.

For each exhibition that is currently on view or upcoming, return:
- title: if the listing names both the artist(s) and a show title, "Artist: Show Title"; otherwise whichever is given. Copy names exactly as printed.
- artists: artist names if listed, else null.
- start_date / end_date: YYYY-MM-DD. "Through May 10, 2027" means start_date null, end_date 2027-05-10. "Opens Jan 30, 2027" with no closing date means start_date 2027-01-30, end_date null. If a year is missing, use the year that puts the date nearest to today and consistent with the rest of the page. If only a season or month is given for the end ("Through Spring 2027", "Through March 2027"), use the last day of that month, or for seasons: Winter = Feb 28, Spring = May 31, Summer = Aug 31, Fall = Nov 30.
- status: "on_view" if it is open today, "upcoming" if it opens later.
- detail_url: the [link: ...] URL for that exhibition's own page, copied exactly. null if none.
- image_url: the [img: ...] URL that belongs to that exhibition, copied exactly. null if none.
- location_text: the building, branch, city, or address printed for it (e.g. "New York, 19th Street", "London", "Floor 5"), else null.
- description: one or two sentences from the page about it, else null.

Do NOT include: past or archived exhibitions; online-only or virtual exhibitions; permanent-collection displays or "ongoing" installations with no closing date and no opening date; public art far from the venue; exhibitions in other cities; events like talks, tours, or parties.
Never invent a date, URL, or image. Return an empty array if there are none.`;
}

const EXHIBITION_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title:         { type: Type.STRING },
    artists:       { type: Type.STRING, nullable: true },
    start_date:    { type: Type.STRING, nullable: true, description: 'YYYY-MM-DD' },
    end_date:      { type: Type.STRING, nullable: true, description: 'YYYY-MM-DD' },
    status:        { type: Type.STRING, enum: ['on_view', 'upcoming'] },
    detail_url:    { type: Type.STRING, nullable: true },
    image_url:     { type: Type.STRING, nullable: true },
    location_text: { type: Type.STRING, nullable: true },
    description:   { type: Type.STRING, nullable: true },
  },
  required: ['title', 'status'],
};

const MODELS = ['gemini-flash-latest', 'gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-flash-lite-latest'];

export async function extractExhibitionsWithLLM(annotatedText, url, { today, market = 'nyc', venueName = null } = {}) {
  if (!annotatedText?.trim()) return [];

  const response = await generateWithRetry(ai, MODELS, {
    config: {
      systemInstruction: systemInstruction({ today, market, venueName }),
      responseMimeType: 'application/json',
      responseSchema: { type: Type.ARRAY, items: EXHIBITION_SCHEMA },
      maxOutputTokens: 8192,
    },
    contents: `Page URL: ${url}\n\nPage text:\n${annotatedText}`,
  });

  const raw = response?.text?.trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
