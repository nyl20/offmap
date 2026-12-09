// Orchestrates one source end-to-end: fetch (plain, or rendered for
// render_mode='headless') -> cache/diff short-circuit -> detect ->
// deterministic/adapter extraction -> render-escalation check -> LLM
// tiers (budget-permitting) -> validate. Every exit point returns a
// `status` + (when relevant) a `reasonCode` — callers (genericurl/index.js,
// pipelines/onboard-source.js) translate that into event_sources health
// updates. Nothing in here ever fabricates a row: every path either returns
// validated rows or an explicit empty/failure result.
//
// Two content kinds (event_sources.content_kind):
//   'events'      — dated programs (talks, tours, parties). The original
//                   path, below.
//   'exhibitions' — museum/gallery shows with a date RANGE; see
//                   processExhibitions(). Uses JSON-LD when the site has it
//                   (e.g. Zwirner's ExhibitionEvent), else one
//                   exhibition-specific LLM call, then per-show detail-page
//                   enrichment.
//
// Optional sourceRow fields read here (beyond the event_sources columns):
//   venue: { name, address } — the source's own venue (event_sources.venue_id,
//          resolved by the caller), applied to rows the same way dia.js/
//          umma.js hardcode theirs.

import { fetchHtml } from './fetchRaw.js';
import { detectEventSignals, extractEmbeddedState } from './detectSignals.js';
import { needsHeadlessRender, renderHeadless } from './renderDecision.js';
import { stripToVisibleText } from './extract/trimText.js';
import { trimAnnotatedText } from './extract/annotatedText.js';
import { extractWithSmallLLM } from './extract/llmSmall.js';
import { extractWithLargeLLM } from './extract/llmLarge.js';
import { extractExhibitionsWithLLM } from './extract/llmExhibitions.js';
import { scoreExtraction, passesConfidenceBar, rejectedOnlyForStaleDates } from './validate.js';
import { hashPlainText } from './contentHash.js';
import { findAddressInText, findSiteNameFromTitle } from './extract/siteAddress.js';
import { extractPageImageCandidate, validateImageUrl } from '../utils.js';
import {
  llmExhibitionsToRows, deterministicToExhibitionRows, ensureUniqueSourceUrls,
  applyPinnedVenue, pickKnown,
} from './exhibitionRows.js';
import { enrichFromDetailPages } from './enrichDetail.js';
import { guardLlmRows } from './llmRowGuards.js';
import { marketTimezone, todayInZone, localDateTimeISO } from '../lib/exhibitions.js';

// Reason codes that do NOT count against a source's consecutive_failure_count
// — they reflect a pipeline limitation or a quality signal, not the source
// being unreachable/broken. Kept alongside processSource() since these are
// exactly the statuses it can produce, not a general-purpose enum.
export const SOFT_REASON_CODES = new Set(['llm_budget_exhausted', 'render_unsupported', 'llm_error', null]);

function classifyHttpFailure(status) {
  if (status === 403 || status === 418 || status === 429) return 'blocked';
  return 'not_found'; // 404/410/5xx/anything else non-2xx — conservative default
}

async function tryDeterministicOrAdapter(html, url, detection) {
  // A matched platform adapter is tried whenever one exists, even when
  // JSON-LD/microdata also matched — a specific adapter knows the site's
  // actual data model (e.g. Luma's shadow API returns a whole calendar) and
  // generic JSON-LD can be a deliberately thin SEO summary. The adapter's
  // result wins only if it's at least as complete as the deterministic
  // tier's, so this can only match or improve on today's row count, never
  // regress it — verified live: karo's own JSON-LD lists exactly 1 event,
  // the Luma adapter's shadow-API call recovers all 6.
  if (detection.matchedAdapter) {
    const adapterResult = await detection.matchedAdapter.extract(html, url);
    if (adapterResult && (!detection.deterministic || adapterResult.rows.length >= detection.deterministic.rows.length)) {
      return { ...adapterResult, platform: detection.matchedAdapter.platform };
    }
  }

  if (detection.deterministic) return detection.deterministic;

  if (detection.tier === 'embedded_state' && detection.stateBlob) {
    const result = extractEmbeddedState(html, url, detection.stateBlob);
    if (result) return result;
  }

  return null;
}

// Rows from an LLM tier carry the model's detail_url/image_url picks; keep
// only ones that were literally on the page, and use the detail URL as the
// row's own source_url.
// Naive local times from the model are pinned to the source's market
// timezone (see localDateTimeISO). guardLlmRows (llmRowGuards.js) runs
// first, on the model's own naive local dates: it drops weekday-mismatched,
// virtual-only and closure rows, and tallies them into `drops`.
function linkLlmRows(rawRows, page, timezone, drops = null) {
  const { rows, dropped } = guardLlmRows(rawRows, timezone);
  if (drops) for (const [k, n] of Object.entries(dropped)) drops[k] = (drops[k] ?? 0) + n;
  return rows.map(r => {
    const detail = pickKnown(r.detail_url, page.urls);
    const image = pickKnown(r.image_url, page.images);
    const { detail_url: _d, ...rest } = r;
    return {
      ...rest,
      start_time: localDateTimeISO(r.start_time, timezone),
      end_time: localDateTimeISO(r.end_time, timezone),
      timezone,
      source_url: detail ?? r.source_url,
      image_url: image,
    };
  });
}

// Fetches the source's HTML: rendered up front for render_mode='headless'
// (bot-walled sites — a plain fetch would only ever see the wall), plain
// HTTP otherwise. Returns { html, finalUrl, renderMode } or { failure }.
async function acquire(sourceRow, checkedAt) {
  const url = sourceRow.url;
  if (sourceRow.render_mode === 'headless') {
    try {
      const html = await renderHeadless(url);
      return { html, finalUrl: url, renderMode: 'headless' };
    } catch (err) {
      return { failure: { status: 'failure', reasonCode: err.reasonCode ?? 'render_failed', message: err.message, rows: [], checkedAt, renderMode: 'headless' } };
    }
  }

  let fetched;
  try {
    fetched = await fetchHtml(url);
  } catch (err) {
    return { failure: { status: 'failure', reasonCode: 'blocked', message: err.message, rows: [], checkedAt } };
  }
  if (!fetched.ok) {
    return { failure: { status: 'failure', reasonCode: classifyHttpFailure(fetched.status), message: `HTTP ${fetched.status}`, httpStatus: fetched.status, rows: [], checkedAt } };
  }
  return { html: fetched.html, finalUrl: fetched.finalUrl, renderMode: 'http' };
}

// Options:
//   llmBudget      shared per-run LLM call budget
//   db             Supabase client, used only to skip detail-page fetches for
//                  rows already stored (enrichDetail.js)
//   enrichDetails  fetch each new exhibition's own page for missing fields
//   allowRender    false = never escalate a plain-HTTP source to a paid Apify
//                  render mid-pipeline (discovery/dry runs); sources stored
//                  as render_mode='headless' still render, by definition
export async function processSource(sourceRow, { llmBudget = { used: 0, max: 100 }, db = null, enrichDetails = true, allowRender = true } = {}) {
  const url = sourceRow.url;
  const checkedAt = new Date().toISOString();
  const timezone = marketTimezone(sourceRow.market ?? 'nyc');
  // Context for the events LLM tiers — today's date resolves year-less
  // dates, the venue name lets the model tell on-site from off-site events.
  const llmContext = { today: todayInZone(timezone), market: sourceRow.market ?? 'nyc', venueName: sourceRow.venue?.name ?? null };
  const llmDrops = {};

  const acquired = await acquire(sourceRow, checkedAt);
  if (acquired.failure) return acquired.failure;
  let { html, finalUrl, renderMode } = acquired;

  let visibleText = stripToVisibleText(html);
  const contentHash = hashPlainText(visibleText);

  // Backfills venue_name/venue_address — first from the source's own venue
  // (event_sources.venue_id), then from the site's own posted address — when
  // a tier found real events but no location at all (most notably the
  // Elfsight event-calendar adapter, whose records carry no location field
  // whatsoever). Reads only what the page itself already prints; never
  // invents one. MUST run before scoreExtraction() sees these rows —
  // validate.js's location check rejects a row outright for missing
  // venue_name/venue_address, so backfilling after scoring would be too late
  // to save an otherwise-valid row (this was a real bug: 105 real Elfsight
  // events were all discarded as "missing_location" before the backfill was
  // moved here).
  function backfillLocation(rows) {
    // Floating local times (e.g. an "Add to calendar" link's dates with no
    // Z and no ctz) are in the source's own market timezone.
    rows = rows.map(r => (r.timezone || /([+-]\d{2}:?\d{2}|Z)$/i.test(String(r.start_time ?? ''))) ? r : { ...r, timezone });
    const pinned = applyPinnedVenue(rows, sourceRow.venue);
    const needsAddress = pinned.some(r => !r.venue_address);
    const needsName = pinned.some(r => !r.venue_name);
    if (!needsAddress && !needsName) return pinned;
    const fallbackAddress = needsAddress ? findAddressInText(visibleText) : null;
    const fallbackName = needsName ? findSiteNameFromTitle(html) : null;
    if (!fallbackAddress && !fallbackName) return pinned;
    return pinned.map(r => ({
      ...r,
      venue_address: r.venue_address ?? fallbackAddress,
      venue_name: r.venue_name ?? fallbackName,
    }));
  }

  // Cache/diff short-circuit, before detection ever runs. Scoped to sources
  // whose fetched page IS the data: render_mode='http' (JSON-LD/microdata/
  // embedded-state/Webflow pages, Eventbrite/Partiful's embedded JSON) and
  // 'headless' (the rendered page, not the empty shell). A source running
  // through Luma's shadow-API path is deliberately excluded — its page shell
  // is close to static from one day to the next even when the underlying
  // calendar data changes, so hashing the page text would wrongly skip real
  // updates.
  if ((sourceRow.render_mode === 'http' || sourceRow.render_mode === 'headless')
      && sourceRow.last_content_hash === contentHash) {
    return { status: 'unchanged', rows: [], checkedAt, contentHash, renderMode, platform: sourceRow.platform ?? null };
  }

  if (sourceRow.content_kind === 'exhibitions') {
    return processExhibitions({ sourceRow, html, finalUrl, renderMode, contentHash, checkedAt, llmBudget, db, enrichDetails, allowRender, backfillLocation, visibleText });
  }

  let detection = detectEventSignals(html, finalUrl);

  if (detection.verdict === 'no') {
    return { status: 'no_signal', reasonCode: 'no_signal', rows: [], checkedAt, detectionTier: 'none', contentHash, renderMode };
  }

  // Tier 1: deterministic (JSON-LD/microdata/embedded-state) or platform
  // adapter — all free, all tried before anything more expensive.
  let tier1 = await tryDeterministicOrAdapter(html, finalUrl, detection);
  let scored = tier1 ? scoreExtraction(backfillLocation(tier1.rows), { text: visibleText, baseConfidence: tier1.confidence }) : null;
  let detectionTier = tier1?.detectionTier ?? detection.tier;
  renderMode = tier1?.renderMode ?? renderMode;
  const platform = tier1?.platform ?? detection.matchedAdapter?.platform ?? null;

  // A reliable structured/adapter source that found real, well-formed
  // records rejected ONLY for being outside the plausible date window (not
  // for a missing title/location) has already given a confident answer:
  // "nothing current." An LLM read of the same page's rendered text can't
  // discover events the structured source didn't mention, so there's
  // nothing to gain by escalating — verified live against a real Luma
  // calendar page during implementation (see validate.js).
  if (tier1?.rows?.length && scored && rejectedOnlyForStaleDates(scored)) {
    return { status: 'success_empty', reasonCode: null, rows: [], checkedAt, detectionTier, contentHash, renderMode, platform };
  }

  // Render escalation only even considered once tier 1 has already failed
  // to clear the bar and detection itself was never confident either way.
  // A successful render replaces the page for every tier below, and flips
  // the source to render_mode='headless' for future runs.
  if (allowRender && renderMode !== 'headless' && (!scored || !passesConfidenceBar(scored))) {
    const renderCheck = needsHeadlessRender(html, detection);
    if (renderCheck.needed) {
      try {
        html = await renderHeadless(url);
      } catch (err) {
        return {
          status: 'failure',
          reasonCode: err.reasonCode ?? 'render_failed',
          message: err.message,
          rows: [],
          checkedAt,
          detectionTier,
          contentHash,
        };
      }
      renderMode = 'headless';
      visibleText = stripToVisibleText(html);
      detection = detectEventSignals(html, finalUrl);
      tier1 = await tryDeterministicOrAdapter(html, finalUrl, detection);
      scored = tier1 ? scoreExtraction(backfillLocation(tier1.rows), { text: visibleText, baseConfidence: tier1.confidence }) : null;
      detectionTier = tier1?.detectionTier ?? detection.tier;
    }
  }

  // Tiers 2/3: LLM extraction on trimmed, link-annotated text, only on a
  // concrete validation failure/gap, and only within this run's shared LLM
  // budget — once exhausted, remaining sources are skipped for this run
  // rather than silently continuing to spend (see genericurl/index.js).
  if (!scored || !passesConfidenceBar(scored)) {
    if (llmBudget.used >= llmBudget.max) {
      return {
        status: scored?.rows.length ? 'low_confidence' : 'extraction_empty',
        reasonCode: 'llm_budget_exhausted',
        rows: scored?.rows ?? [],
        checkedAt,
        detectionTier,
        contentHash,
        renderMode,
        platform,
      };
    }

    const smallPage = trimAnnotatedText(html, finalUrl, { maxChars: 8000 });
    llmBudget.used++;
    const smallRows = linkLlmRows(await extractWithSmallLLM(smallPage.text, finalUrl, llmContext).catch(() => []), smallPage, timezone, llmDrops);
    const smallScored = scoreExtraction(backfillLocation(smallRows), { text: smallPage.text, baseConfidence: 0.6 });

    if (passesConfidenceBar(smallScored)) {
      scored = smallScored;
      detectionTier = 'llm_small';
    } else if (smallScored.dateLikeCount >= 2 && llmBudget.used < llmBudget.max) {
      const largePage = trimAnnotatedText(html, finalUrl, { maxChars: 24_000 });
      llmBudget.used++;
      const largeRows = linkLlmRows(await extractWithLargeLLM(largePage.text, finalUrl, llmContext).catch(() => []), largePage, timezone, llmDrops);
      const largeScored = scoreExtraction(backfillLocation(largeRows), { text: largePage.text, baseConfidence: 0.5 });
      const largeIsBetter = largeScored.rows.length >= smallScored.rows.length;
      scored = largeIsBetter ? largeScored : smallScored;
      detectionTier = largeIsBetter ? 'llm_large' : 'llm_small';
    } else {
      scored = smallScored;
      detectionTier = 'llm_small';
    }
  }

  // Page-level og:image/JSON-LD fallback for any row that still has no
  // image_url of its own. One shared page-level image across every such row
  // from this page — strongest when the page is a single organizer's own
  // event page (the common case for an onboarded genericurl source), weaker
  // but never negative when a page lists several distinct events.
  if (scored?.rows?.some(r => !r.image_url)) {
    const pageImage = await validateImageUrl(extractPageImageCandidate(html));
    if (pageImage) {
      scored = { ...scored, rows: scored.rows.map(r => (r.image_url ? r : { ...r, image_url: pageImage })) };
    }
  }

  if (!scored || !scored.rows.length) {
    // Only treat a fully-empty result as a hard failure when there was
    // real reason to expect otherwise: either detection started with a
    // confident 'yes' (real JSON-LD/microdata/embedded-state event records
    // existed at the top of the pipeline), or the final tier's text shows a
    // clear gap (>=3 date-like substrings, nothing extracted from any
    // tier). Every other empty result — a merely-'maybe' verdict that never
    // pans out — is classified as healthy, not broken: counting it as a
    // hard failure would eventually flip a permanently-quiet, perfectly
    // healthy site to 'broken' after 5 daily checks for no real reason.
    const strongInitialSignal = detection.verdict === 'yes';
    const clearGapInFinalText = (scored?.dateLikeCount ?? 0) >= 3;
    const genuinelyEmpty = !strongInitialSignal && !clearGapInFinalText;
    return {
      status: genuinelyEmpty ? 'success_empty' : 'extraction_empty',
      reasonCode: genuinelyEmpty ? null : 'extraction_empty',
      rows: [],
      checkedAt,
      detectionTier,
      contentHash,
      renderMode,
      platform,
      llmDrops,
    };
  }

  return {
    status: scored.confidence >= 0.5 ? 'success' : 'low_confidence',
    reasonCode: scored.confidence >= 0.5 ? null : 'low_confidence',
    // One row per item: LLM rows with no detail link of their own (and
    // JSON-LD nodes with no `url`) would otherwise all share the page URL.
    rows: ensureUniqueSourceUrls(scored.rows, finalUrl),
    checkedAt,
    detectionTier,
    contentHash,
    renderMode,
    platform,
    llmDrops,
  };
}

// Pages with less visible text than this after annotation are treated as an
// unrendered JS shell (the Guggenheim's exhibitions page is ~250 chars of
// cookie banner + "doesn't work without JavaScript").
const MIN_EXHIBITION_PAGE_CHARS = 400;

async function processExhibitions({ sourceRow, html, finalUrl, renderMode, contentHash, checkedAt, llmBudget, db, enrichDetails, allowRender, backfillLocation, visibleText }) {
  const market = sourceRow.market ?? 'nyc';
  const timezone = marketTimezone(market);
  const base = { checkedAt, contentHash, renderMode, platform: null };

  // Tier 1: schema.org ExhibitionEvent/Event JSON-LD or microdata — free.
  const deterministic = detectEventSignals(html, finalUrl).deterministic;
  let rows = deterministic ? deterministicToExhibitionRows(deterministic.rows, { market }) : [];
  let detectionTier = rows.length ? deterministic.detectionTier : null;
  let baseConfidence = deterministic?.confidence ?? 0.9;

  if (!rows.length) {
    let page = trimAnnotatedText(html, finalUrl, { maxChars: 24_000 });

    if (page.text.length < MIN_EXHIBITION_PAGE_CHARS && renderMode !== 'headless') {
      if (!allowRender) {
        return { ...base, status: 'failure', reasonCode: 'render_unsupported', message: 'page is an unrendered JS shell — needs render_mode=headless', rows: [], detectionTier: 'none' };
      }
      try {
        html = await renderHeadless(sourceRow.url);
      } catch (err) {
        return { ...base, status: 'failure', reasonCode: err.reasonCode ?? 'render_failed', message: err.message, rows: [], detectionTier: 'none' };
      }
      renderMode = 'headless';
      base.renderMode = 'headless';
      visibleText = stripToVisibleText(html);
      page = trimAnnotatedText(html, finalUrl, { maxChars: 24_000 });
    }

    if (llmBudget.used >= llmBudget.max) {
      return { ...base, status: 'extraction_empty', reasonCode: 'llm_budget_exhausted', rows: [], detectionTier: 'none' };
    }
    llmBudget.used++;
    let llmError = null;
    const items = await extractExhibitionsWithLLM(page.text, finalUrl, {
      today: todayInZone(timezone),
      market,
      venueName: sourceRow.venue?.name ?? null,
    }).catch(err => { llmError = err; return []; });

    if (llmError) {
      // A Gemini outage (after geminiRetry.js's retries) is a pipeline
      // limitation, not the source breaking — 'llm_error' is a soft reason
      // code, so a multi-day outage can't flip healthy sources to 'broken'.
      return { ...base, status: 'extraction_empty', reasonCode: 'llm_error', message: `LLM error: ${llmError.message}`, rows: [], detectionTier: 'llm_large' };
    }
    rows = llmExhibitionsToRows(items, { pageUrl: finalUrl, market, urls: page.urls, images: page.images });
    detectionTier = 'llm_large';
    baseConfidence = 0.8;
    if (!items.length) {
      // An exhibitions page the model read and found nothing current on.
      // Healthy-but-empty, same as a quiet events page.
      return { ...base, status: 'success_empty', reasonCode: null, rows: [], detectionTier };
    }
  }

  rows = ensureUniqueSourceUrls(rows, finalUrl);

  let detailFetches = 0;
  if (enrichDetails && renderMode !== 'headless') {
    const enriched = await enrichFromDetailPages(rows, { db, timezone });
    rows = enriched.rows;
    detailFetches = enriched.fetched;
  }

  const scored = scoreExtraction(backfillLocation(rows), { text: visibleText, baseConfidence });

  if (!scored.rows.length) {
    // The page was read and listed shows, just none placeable here and now
    // (all in other cities, all closed, none with a closing date yet) — a
    // quiet source, not a broken one.
    return {
      ...base,
      status: 'success_empty',
      reasonCode: null,
      message: `no current local exhibitions (${rows.length} kept after market filter${scored.reasonCodes.length ? `; rejected: ${[...new Set(scored.reasonCodes)].join(', ')}` : ''})`,
      rows: [],
      detectionTier,
    };
  }

  return {
    ...base,
    status: scored.confidence >= 0.5 ? 'success' : 'low_confidence',
    reasonCode: scored.confidence >= 0.5 ? null : 'low_confidence',
    rows: scored.rows,
    detectionTier,
    detailFetches,
  };
}
