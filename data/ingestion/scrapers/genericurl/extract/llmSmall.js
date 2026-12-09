// Tier 2 extraction: a small, cheap Gemini call on a trimmed text snippet —
// only reached when tier 1 (deterministic JSON-LD/microdata/platform
// adapter) found nothing usable. Text-only input (no image/video tokens,
// unlike per-image/per-frame Vision OCR calls), and
// the "-latest" lite alias specifically because it's the cheapest model in
// the family already used in this codebase — most sites should never reach
// tier 3, so this is where per-call cost matters most in aggregate.
//
// Uses the `-latest` alias (gemini-flash-lite-latest) rather than a pinned
// version, matching how scrapers/instagram/parseEvent.js already pins to
// `gemini-flash-latest` rather than a dated model id — verified live during
// implementation that a pinned id (gemini-2.5-flash-lite) had already been
// retired ("no longer available to new users"), which a `-latest` alias is
// built to avoid.

import { generateWithRetry } from './geminiRetry.js';
import { GoogleGenAI, Type } from '@google/genai';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

// The page text (extract/annotatedText.js) keeps each listing's own link and
// image inline as markers; asking for them back is what gives every row its
// own source_url instead of all sharing the listing page's URL (which
// insert_event's ON CONFLICT (source_url) collapsed to a single row).
export const LINK_MARKER_INSTRUCTION = `The text keeps links and images inline as [link: URL] and [img: URL] markers next to the
listing they belong to. For each event, set detail_url to the [link: ...] URL of that event's own
page and image_url to its [img: ...] URL, copied exactly — or null if there is none. Never make up a URL.`;

const SYSTEM_INSTRUCTION = `You extract event listings from webpage text for an events-map app.

Given text scraped from a venue or organization's website, extract structured details for every
distinct upcoming or recent event described. The text may describe zero events (e.g. a page with
no current listings), one event, or several. Extract each one separately.

Only extract events that have a clear specific date. Do not invent or guess a date for an event
that doesn't state one. Return an empty array if the text does not describe any specific events.

${LINK_MARKER_INSTRUCTION}`;

export const EVENT_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title:         { type: Type.STRING },
    description:   { type: Type.STRING, nullable: true },
    start_time:    { type: Type.STRING, description: 'ISO 8601 date or datetime, e.g. 2026-09-12 or 2026-09-12T20:00:00' },
    end_time:      { type: Type.STRING, nullable: true },
    venue_name:    { type: Type.STRING, nullable: true },
    venue_address: { type: Type.STRING, nullable: true },
    price_text:    { type: Type.STRING, nullable: true, description: 'e.g. "$20", "Free", "$15-$25"' },
    is_free:       { type: Type.BOOLEAN, nullable: true },
    ticket_url:    { type: Type.STRING, nullable: true },
    detail_url:    { type: Type.STRING, nullable: true },
    image_url:     { type: Type.STRING, nullable: true },
    // Checks on the model's own reading of the page (see
    // genericurl/llmRowGuards.js): the weekday exactly as printed lets a
    // wrong-year guess for a year-less date ("Tuesday, Dec 1") be caught.
    weekday_text:          { type: Type.STRING, nullable: true, description: 'Day-of-week name exactly as printed next to the date ("Tuesday", "Tue"), or null if the page prints none' },
    is_virtual_only:       { type: Type.BOOLEAN, nullable: true, description: 'true if the event happens only online (Zoom, Crowdcast, livestream) with no in-person attendance' },
    is_closure_or_private: { type: Type.BOOLEAN, nullable: true, description: 'true for store closures, holiday/changed hours, or private/members-only events the public cannot attend' },
  },
  required: ['title', 'start_time'],
};

export const RESPONSE_SCHEMA = { type: Type.ARRAY, items: EVENT_SCHEMA };

const MARKET_LABEL = {
  nyc: 'New York City',
  'metro-detroit': 'Metro Detroit, Michigan',
};

// Per-call context appended to either tier's system instruction. Without
// today's date the model had to guess the year of a year-less date such as
// "Tuesday, Dec 1" (common on hand-edited venue pages).
export function eventContextInstruction({ today = null, market = null, venueName = null } = {}) {
  const lines = [];
  if (today) {
    lines.push(`Today is ${today}. When a date has no year, use the year that puts it nearest to today — a date earlier this month or last month is in the past, not next year.`);
  }
  if (venueName || market) {
    lines.push(`The site belongs to: ${venueName ?? 'an organization'}${market ? ` in ${MARKET_LABEL[market] ?? market}` : ''}.`);
  }
  lines.push(`For venue_name/venue_address: if an event is held somewhere other than the site's own venue (a library, auditorium, park, another bar), give that place's name and address as printed. Never put the site's own venue name with another place's address.`);
  lines.push('Set weekday_text to the day-of-week name printed with the date, if any. Set is_virtual_only and is_closure_or_private as described in the schema.');
  return `\n\n${lines.join('\n')}`;
}

export function toRows(parsed, sourceUrl) {
  if (!Array.isArray(parsed)) return [];
  return parsed.map(e => ({
    title:         e.title,
    description:   e.description ?? null,
    start_time:    e.start_time,
    end_time:      e.end_time ?? null,
    venue_name:    e.venue_name ?? null,
    venue_address: e.venue_address ?? null,
    price_text:    e.price_text ?? null,
    is_free:       e.is_free === true ? 'true' : e.is_free === false ? 'false' : null,
    ticket_url:    e.ticket_url ?? null,
    detail_url:    e.detail_url ?? null,
    image_url:     e.image_url ?? null,
    weekday_text:  e.weekday_text ?? null,
    is_virtual_only:       e.is_virtual_only === true,
    is_closure_or_private: e.is_closure_or_private === true,
    source_url:    sourceUrl,
  }));
}

export async function extractWithSmallLLM(trimmedText, url, context = {}) {
  if (!trimmedText?.trim()) return [];

  const response = await generateWithRetry(ai, ['gemini-flash-lite-latest', 'gemini-flash-lite-latest', 'gemini-flash-lite-latest'], {
    config: {
      systemInstruction: SYSTEM_INSTRUCTION + eventContextInstruction(context),
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA,
      maxOutputTokens: 8192,
    },
    contents: `Page URL: ${url}\n\nPage text:\n${trimmedText}`,
  });

  const raw = response?.text?.trim();
  if (!raw) return [];

  let parsed;
  try { parsed = JSON.parse(raw); } catch { return []; }

  return toRows(parsed, url);
}
