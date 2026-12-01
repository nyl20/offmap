// Bureau (gallery) — bureau-inc.com.
//
// Not routed through genericurl: the homepage has no JSON-LD/microdata and
// no keyword match reachable before stripToVisibleText() strips the <nav>
// containing "EXHIBITIONS" (see detectSignals.js), so it would always fall
// to an LLM read of "Libby Rothfeld The World Is Not Enough September 10 -
// October 24, 2026 …" — free-text that's actually sourced from a plain
// JSON endpoint. bureau-inc.com is Gatsby + Contentful; Gatsby exposes the
// exact GraphQL-sourced data that rendered the page as a static JSON file
// at /page-data/<route>/page-data.json (verified live — no auth, no
// rendering, same data the homepage shows). Reading that directly is free
// and exact, where genericurl's LLM tiers would be guessing at structure
// from rendered text.
//
// mainInformation.raw is a Contentful rich-text document (a JSON string)
// whose paragraphs each wrap one exhibition as an `entry-hyperlink` node;
// `references` already resolves that hyperlink's target id to the
// exhibition's title/slug, so no second request to a Contentful API is
// needed. The hyperlink's own inline text carries the artist name, show
// title, and run dates as one free-text blob (e.g. "Libby Rothfeld\nThe
// World Is Not Enough\nSeptember 10 - October 24, 2026") — parsed here with
// a dedicated regex since bbg.js/utils.js's date parsers assume a single
// date, not a "Month D - Month D, YYYY" run.

import fetch from 'node-fetch';

export const name = 'bureau';
export const envKey = null;

const BASE          = 'https://bureau-inc.com';
const PAGE_DATA_URL = `${BASE}/page-data/index/page-data.json`;
const VENUE_NAME    = 'Bureau';
const VENUE_ADDRESS = '112 Duane Street, New York, NY 10007'; // printed on bureau-inc.com/info

const MONTH_IDX = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

// "September 10 - October 24, 2026" (also tolerates an en dash and a
// one-sided year, e.g. missing on the start month, which this format never
// actually omits — the year only appears once, at the end).
const DATE_RANGE_RE =
  /([A-Za-z]+)\s+(\d{1,2})\s*[-–]\s*([A-Za-z]+)\s+(\d{1,2}),?\s*(\d{4})/;

function parseDateRange(text) {
  const m = text.match(DATE_RANGE_RE);
  if (!m) return null;
  const [, startMonth, startDay, endMonth, endDay, year] = m;
  const sMon = MONTH_IDX[startMonth.slice(0, 3).toLowerCase()];
  const eMon = MONTH_IDX[endMonth.slice(0, 3).toLowerCase()];
  if (sMon === undefined || eMon === undefined) return null;
  const start = new Date(parseInt(year), sMon, parseInt(startDay), 10, 0, 0);
  const end   = new Date(parseInt(year), eMon, parseInt(endDay), 18, 0, 0);
  if (isNaN(start) || isNaN(end)) return null;
  return { start: start.toISOString(), end: end.toISOString() };
}

// Concatenates every plain-text node under one entry-hyperlink's own
// `content` array — this is where the artist/show/dates text actually
// lives, not on the paragraph itself.
function hyperlinkText(node) {
  return (node.content ?? [])
    .filter(n => n.nodeType === 'text')
    .map(n => n.value)
    .join('');
}

// Walks an arbitrary Contentful rich-text document — nested `content`
// arrays, block types (paragraph/heading/list/blockquote), inline marks
// (bold/italic) — and flattens it to plain text. Broader than
// hyperlinkText() above, which only ever needs the flat text children of one
// entry-hyperlink node; a press release has real block structure.
const RICH_TEXT_BLOCK_TYPES = new Set([
  'paragraph', 'heading-1', 'heading-2', 'heading-3', 'heading-4', 'heading-5',
  'heading-6', 'unordered-list', 'ordered-list', 'list-item', 'blockquote',
]);

function richTextToPlainText(node) {
  if (!node) return '';
  if (node.nodeType === 'text') return node.value ?? '';
  const inner = (node.content ?? []).map(richTextToPlainText).join('');
  return RICH_TEXT_BLOCK_TYPES.has(node.nodeType) ? `${inner}\n\n` : inner;
}

function parseDescription(richText) {
  if (!richText?.raw) return null;
  let doc;
  try { doc = JSON.parse(richText.raw); } catch { return null; }
  const text = richTextToPlainText(doc).replace(/\n{3,}/g, '\n\n').trim();
  return text || null;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Per-exhibition Gatsby page-data — the homepage payload fetched below only
// has each show's title/slug/dates, but every exhibition's own route exposes
// its hero image and full press release (verified live — same no-auth
// static JSON pattern as PAGE_DATA_URL). Soft-fails to {} on any problem: a
// missing or reshaped detail page should degrade to the current
// image/description-less row, not break the whole scrape.
async function fetchExhibitionDetail(slug) {
  let res;
  try {
    res = await fetch(`${BASE}/page-data/exhibitions/${slug}/page-data.json`);
  } catch {
    return {};
  }
  if (!res.ok) return {}; // 403/404/429/etc — detail page unavailable or changed shape

  let json;
  try { json = await res.json(); } catch { return {}; }

  const ex = json?.result?.data?.contentfulExhibition;
  if (!ex) return {};

  return {
    image_url:   ex.mainImage?.gatsbyImageData?.images?.fallback?.src ?? null,
    description: parseDescription(ex.pressReleaseRichText),
  };
}

function extractRows(mainInformation) {
  if (!mainInformation?.raw) return [];

  let doc;
  try { doc = JSON.parse(mainInformation.raw); } catch { return []; }

  const references = new Map((mainInformation.references ?? []).map(r => [r.contentful_id, r]));
  const rows = [];

  for (const paragraph of doc.content ?? []) {
    for (const node of paragraph.content ?? []) {
      if (node.nodeType !== 'entry-hyperlink') continue;

      const ref = references.get(node.data?.target?.sys?.id);
      if (!ref?.title || !ref?.slug) continue;

      const text = hyperlinkText(node).replace(/\s+/g, ' ').trim();
      const range = parseDateRange(text);
      if (!range) continue; // no parseable run dates — nothing to place on a calendar

      rows.push({
        title:         ref.title,
        slug:          ref.slug,
        venue_name:    VENUE_NAME,
        venue_address: VENUE_ADDRESS,
        start_time:    range.start,
        end_time:      range.end,
        timezone:      'America/New_York',
        category:      'Art',
        tags:          [],
        description:   null,
        price_text:    null,
        is_free:       'false',
        image_url:     null,
        source_url:    `${BASE}/exhibitions/${ref.slug}`,
        source_name:   'Bureau',
        confidence_score: 0.9,
        review_status: 'candidate',
      });
    }
  }

  return rows;
}

export async function fetchEvents() {
  let res;
  try {
    res = await fetch(PAGE_DATA_URL);
  } catch (err) {
    throw new Error(`Bureau network error: ${err.message}`);
  }

  if (res.status === 403 || res.status === 429) {
    console.warn(`[bureau] blocked (HTTP ${res.status}) — returning 0 events`);
    return [];
  }
  if (!res.ok) throw new Error(`Bureau HTTP ${res.status}`);

  const json = await res.json();
  const mainInformation = json?.result?.data?.contentfulHomepage?.mainInformation;
  const rows = extractRows(mainInformation);
  if (!rows.length) {
    console.warn('[bureau] 0 events extracted — bureau-inc.com may have changed its page structure or Gatsby data shape');
  }

  // One extra fetch per exhibition for its hero image + press release — the
  // homepage payload above never carries either. Sequential with a small
  // delay rather than Promise.all: a gallery homepage only lists a handful
  // of shows at a time, so no concurrency-limiter dependency is warranted.
  for (const row of rows) {
    const detail = await fetchExhibitionDetail(row.slug);
    if (detail.image_url) row.image_url = detail.image_url;
    if (detail.description) row.description = detail.description;
    await sleep(400);
  }

  return rows;
}
