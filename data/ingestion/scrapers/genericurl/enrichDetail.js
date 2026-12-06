// Detail-page enrichment for rows extracted from a listing page — the step
// that brings generic extraction up to the quality of the hand-written
// scrapers (dia.js/umma.js/icp.js), which read a show's own page/card for
// its real opening date, photo, and blurb.
//
// Listing pages routinely omit exactly these: Whitney's /exhibitions prints
// only "Through May 10, 2027"; many gallery listings carry no description.
// Each show's own page nearly always has them (JSON-LD, og:image,
// og:description, or a printed "Oct 10, 2026 – May 10, 2027").
//
// Cost control: only rows NOT already stored (source_url not in events),
// only rows missing something, capped per source per run, plain HTTP only
// (callers skip this for headless sources — their detail pages sit behind
// the same bot wall). Never overwrites a value the listing already gave.

import { load } from 'cheerio';
import { fetchHtml } from './fetchRaw.js';
import { extractDeterministic } from './extract/deterministic.js';
import { stripToVisibleText } from './extract/trimText.js';
import { extractPageImageCandidate, validateImageUrl } from '../utils.js';
import { exhibitionBoundaryISO, findDateRanges, todayInZone } from '../lib/exhibitions.js';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function storedSourceUrls(db, urls) {
  const stored = new Set();
  if (!db || !urls.length) return stored;
  for (let i = 0; i < urls.length; i += 100) {
    const chunk = urls.slice(i, i + 100);
    const { data, error } = await db.from('events').select('source_url').in('source_url', chunk);
    if (error) throw new Error(`enrichDetail lookup failed: ${error.message}`);
    for (const r of data ?? []) stored.add(r.source_url);
  }
  return stored;
}

function metaDescription($) {
  const raw = $('meta[property="og:description"]').attr('content')
    ?? $('meta[name="description"]').attr('content')
    ?? null;
  const text = raw?.replace(/\s+/g, ' ').trim();
  return text && text.length >= 40 ? text.slice(0, 600) : null;
}

// A detail page's meta description is sometimes another show's (seen live:
// Zwirner's "James Welling" page carried René Daniëls' og:description).
// Require it to mention at least one distinctive word of the row's title.
function significantWords(text) {
  return String(text ?? '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().split(/[^a-z0-9]+/)
    .filter(w => w.length >= 4);
}

function descriptionMatchesTitle(description, title) {
  const words = significantWords(title);
  if (!words.length) return true;
  const desc = new Set(significantWords(description));
  return words.some(w => desc.has(w));
}

function absolutize(url, base) {
  if (!url) return null;
  try { return new URL(url, base).toString(); } catch { return null; }
}

// Opening date for a show whose listing gave only a closing date: a date
// range on its own page whose END matches the known closing day.
function findOpeningDay(html, url, endDay) {
  const det = extractDeterministic(html, url);
  for (const r of det?.rows ?? []) {
    if (String(r.end_time ?? '').slice(0, 10) === endDay && /^\d{4}-\d{2}-\d{2}/.test(String(r.start_time))) {
      return String(r.start_time).slice(0, 10);
    }
  }
  const match = findDateRanges(stripToVisibleText(html)).find(r => r.end === endDay);
  return match?.start ?? null;
}

function needsEnrichment(row) {
  return !String(row.source_url ?? '').includes('#')
    && (row.start_inferred || !row.description || !row.image_url);
}

/**
 * @returns {Promise<{ rows: object[], fetched: number }>}
 */
export async function enrichFromDetailPages(rows, { db = null, max = 15, timezone = 'America/New_York', delayMs = 250 } = {}) {
  const candidates = rows.filter(needsEnrichment);
  if (!candidates.length) return { rows, fetched: 0 };

  let stored;
  try {
    stored = await storedSourceUrls(db, candidates.map(r => r.source_url));
  } catch (err) {
    console.warn(`[genericurl] ${err.message} — skipping detail enrichment`);
    return { rows, fetched: 0 };
  }

  const todo = new Set(candidates.filter(r => !stored.has(r.source_url)).slice(0, max));
  let fetched = 0;
  const out = [];

  for (const row of rows) {
    if (!todo.has(row)) { out.push(row); continue; }
    let page;
    try {
      page = await fetchHtml(row.source_url, { timeoutMs: 12_000 });
    } catch {
      page = null;
    }
    fetched++;
    if (delayMs) await sleep(delayMs);
    if (!page?.ok) { out.push(row); continue; }

    const next = { ...row };
    const $ = load(page.html);

    if (!next.image_url) {
      next.image_url = await validateImageUrl(absolutize(extractPageImageCandidate(page.html), page.finalUrl));
    }
    if (!next.description) {
      const description = metaDescription($);
      if (description && descriptionMatchesTitle(description, next.title)) next.description = description;
    }
    if (next.start_inferred && next.end_time) {
      const endDay = todayInZone(timezone, new Date(next.end_time));
      const openingDay = findOpeningDay(page.html, page.finalUrl, endDay);
      const startTime = openingDay ? exhibitionBoundaryISO(openingDay, 'start', timezone) : null;
      if (startTime && new Date(startTime) <= new Date(next.end_time)) {
        next.start_time = startTime;
        next.start_inferred = false;
      }
    }
    out.push(next);
  }

  return { rows: out, fetched };
}
