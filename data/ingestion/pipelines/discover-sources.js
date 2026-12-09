// Finds listing pages (events / exhibitions) on the websites of venues we
// already have, test-extracts each one, and (with --commit) registers the
// ones that work as 'candidate' event_sources pinned to their venue — for a
// person to promote via supabase/reviews/event_sources_review.sql.
//
//   node pipelines/discover-sources.js --profile=art --limit=50                       # dry run, NYC + Detroit
//   node pipelines/discover-sources.js --profile=bookstores --market=nyc --limit=50
//   node pipelines/discover-sources.js --profile=bookstores --limit=200 --commit
//
// npm aliases: `discover-art-sources` (--profile=art) and
// `discover-bookstore-sources` (--profile=bookstores).
//
// A profile (PROFILES below) decides which venues are eligible, how links on
// their homepage are ranked, and the fallback_category_hints the sources it
// registers get.
//
// Per venue (one source max, to keep LLM spend bounded):
//   1. plain-fetch venues.website_url
//   2. rank same-site links with the profile's patterns; skip archive/past/
//      shop/ticket links
//   3. run the genericurl pipeline on the best link (dry: no detail-page
//      enrichment, LLM budget 2)
//   4. passes = >=1 valid row and average confidence >= the profile's passBar
//
// Sites that refuse a plain fetch, or serve a JavaScript-only shell, are
// reported as "needs headless" (with the platform when recognizable) and NOT
// rendered — Apify renders cost money, so those are a per-site decision (add
// them to the profile's curated config with render: headless).
//
// Writes a JSON report to logs/ every run.

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'cheerio';
import { getDb } from '../db/supabase.js';
import { insertSource } from '../db/eventSources.js';
import { fetchHtml } from '../scrapers/genericurl/fetchRaw.js';
import { processSource } from '../scrapers/genericurl/pipeline.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CONCURRENCY = 4;

const PROFILES = {
  art: {
    label: 'Visual Arts & Museums',
    venueFilter: q => q.contains('categories', ['Visual Arts & Museums']),
    // Exhibitions first (score 10), then events (5).
    patterns: [
      { kind: 'exhibitions', score: 10, re: /\b(exhibitions?|on[\s-]view|current(?:ly)?[\s-](?:on[\s-]view|exhibitions?|shows?)|now[\s-]showing|shows)\b/i },
      { kind: 'events', score: 5, re: /\b(events?|calendar|programs?|programming|what'?s[\s-]on|happenings)\b/i },
    ],
    bonusRe: /current|on[\s-]view/i,
    skipRe: /\b(past|archive|previous|virtual|online|digital|shop|store|ticket|donat|member|press|rent|private[\s-]events?|venue[\s-]hire|careers?|jobs|login|cart|newsletter|subscribe)\b/i,
    fallbackCategoryHints: [],
    passBar: 0.6,
  },
  bookstores: {
    label: 'bookstore (sub_category Books)',
    venueFilter: q => q.contains('sub_categories', ['Books']),
    patterns: [
      { kind: 'events', score: 10, re: /\b(events?|calendar|upcoming|readings?|author[\s-](?:events?|talks?|series)|happenings|what'?s[\s-](?:on|happening)|programs?|programming)\b/i },
    ],
    bonusRe: /upcoming|calendar|in[\s-]store/i,
    // Unlike art, "store" and "ticket" stay allowed ("In-Store Events",
    // "Ticketed Events" are exactly the listing pages wanted here).
    skipRe: /\b(past|archive|previous|virtual|online|digital|donat|member(ship)?|press|rent(al)?|private[\s-]events?|venue[\s-]hire|careers?|jobs|login|account|cart|checkout|newsletter|subscribe|gift[\s-]?cards?|blog|wish[\s-]?list|pre-?orders?|subscriptions?|book[\s-]?of[\s-]the[\s-]month|search)\b/i,
    fallbackCategoryHints: ['Talks & Education'],
    // Same bar as the curated seed / a venue-pinned source's display bar:
    // bookstore listings often carry no per-event description (-0.1), which
    // alone kept 13-event calendars under 0.6 in the 2026-12-06 dry run.
    // Discovered sources are still only 'candidate' until a person promotes them.
    passBar: 0.5,
  },
};

const flags = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => {
  const [k, v] = a.slice(2).split('=');
  return [k, v ?? true];
}));
const profileName = String(flags.profile ?? '');
const profile = PROFILES[profileName];
if (!profile) {
  console.error(`Usage: node pipelines/discover-sources.js --profile=${Object.keys(PROFILES).join('|')} [--market=nyc|metro-detroit] [--limit=N] [--commit]`);
  process.exit(1);
}
const commit = Boolean(flags.commit);
const limit = Number(flags.limit ?? 50);
const markets = flags.market ? [flags.market] : ['nyc', 'metro-detroit'];

function hostOf(u) {
  try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return null; }
}

function sameSite(a, b) {
  return hostOf(a) && hostOf(a) === hostOf(b);
}

export function rankLinks(html, baseUrl, p = profile) {
  const $ = load(html);
  const seen = new Map();
  $('a[href]').each((_, el) => {
    let href;
    try { href = new URL($(el).attr('href'), baseUrl); } catch { return; }
    if (!/^https?:$/.test(href.protocol)) return;
    href.hash = '';
    const url = href.toString();
    if (!sameSite(url, baseUrl) || url.replace(/\/$/, '') === baseUrl.replace(/\/$/, '')) return;
    const text = $(el).text().replace(/\s+/g, ' ').trim().slice(0, 80);
    const haystack = `${text} ${href.pathname.replace(/[-_/]/g, ' ')}`;
    if (p.skipRe.test(haystack) || href.search.length > 40) return;
    const match = p.patterns.find(pt => pt.re.test(haystack));
    if (!match) return;
    // Shallow paths are listing pages; deep ones are usually one item.
    let score = match.score - href.pathname.split('/').filter(Boolean).length;
    if (p.bonusRe?.test(haystack)) score += 2;
    const prev = seen.get(url);
    if (!prev || prev.score < score) seen.set(url, { url, kind: match.kind, text, score });
  });
  return [...seen.values()].sort((a, b) => b.score - a.score);
}

// Recognizable site platforms, for the report — these decide whether a site
// can be read with a plain fetch (Bookmanager is a JavaScript-only shell;
// IndieCommerce sites sit behind a Cloudflare challenge).
export function platformHint(html) {
  const h = String(html ?? '');
  if (/_cf_chl_opt|cf-browser-verification|Just a moment\.\.\./i.test(h)) return 'cloudflare_challenge';
  if (/cdn1\.bookmanager\.com|webpackJsonpbookmanager/i.test(h)) return 'bookmanager';
  if (/indiecommerce|\/sites\/default\/files\//i.test(h)) return 'drupal_indiecommerce';
  if (/static1\.squarespace\.com|Squarespace/i.test(h)) return 'squarespace';
  if (/wix\.com|wixstatic/i.test(h)) return 'wix';
  if (/cdn\.shopify\.com|Shopify\./i.test(h)) return 'shopify';
  if (/tribe-events/i.test(h)) return 'wordpress_tribe';
  if (/wp-content|wp-json/i.test(h)) return 'wordpress';
  return null;
}

// Less visible text than this on a 200 homepage = an unrendered JS shell.
const MIN_HOME_TEXT_CHARS = 300;

async function loadCandidates(db, market) {
  const { data: sources, error: srcErr } = await db.from('event_sources').select('venue_id, url');
  if (srcErr) throw new Error(srcErr.message);
  const linkedVenues = new Set((sources ?? []).map(s => s.venue_id).filter(Boolean));
  const linkedHosts = new Set((sources ?? []).map(s => hostOf(s.url)).filter(Boolean));

  const out = [];
  const hostsThisRun = new Set();
  for (let from = 0; ; from += 1000) {
    const query = db.from('venues')
      .select('id, name, address, website_url, lifetime_event_count')
      .eq('market', market)
      .eq('can_display', true)
      .not('website_url', 'is', null);
    const { data, error } = await profile.venueFilter(query)
      .order('id')
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const v of data ?? []) {
      if (linkedVenues.has(v.id)) continue;
      const host = hostOf(v.website_url);
      if (!host) continue;
      // Social profiles and link-in-bio pages aren't a venue's own site.
      if (/(instagram|facebook|linktr\.ee|twitter|x\.com|tiktok|yelp|google)\./i.test(host)) continue;
      if (linkedHosts.has(host)) continue;
      // Several venue rows can share one website (a chain's branches, or a
      // duplicate venue row) — check that site once.
      if (hostsThisRun.has(host)) continue;
      hostsThisRun.add(host);
      out.push({ ...v, market });
    }
    if (!data || data.length < 1000) break;
  }
  return out;
}

async function evaluate(venue) {
  const base = { venue_id: venue.id, venue: venue.name, market: venue.market, website: venue.website_url };
  let home;
  try {
    home = await fetchHtml(venue.website_url, { timeoutMs: 15_000 });
  } catch (err) {
    return { ...base, outcome: 'unreachable', message: err.message };
  }
  const platform = platformHint(home.html);
  if ([403, 418, 429, 503].includes(home.status) || (home.status === 202 && home.html.length < 1000)) {
    return { ...base, platform, outcome: 'needs_headless', message: `HTTP ${home.status}` };
  }
  if (!home.ok) return { ...base, platform, outcome: 'unreachable', message: `HTTP ${home.status}` };

  const links = rankLinks(home.html, home.finalUrl);
  const best = links[0];
  if (!best) {
    const visible = load(home.html)('body').text().replace(/\s+/g, ' ').trim();
    if (platform === 'bookmanager' || visible.length < MIN_HOME_TEXT_CHARS) {
      return { ...base, platform, outcome: 'needs_headless', message: 'JavaScript-only page' };
    }
    return { ...base, platform, outcome: 'no_listing_link' };
  }

  const result = await processSource(
    { url: best.url, render_mode: 'http', content_kind: best.kind, market: venue.market, venue: { name: venue.name, address: venue.address } },
    { llmBudget: { used: 0, max: 2 }, enrichDetails: false, allowRender: false },
  );
  const rows = result.rows ?? [];
  const avg = rows.length ? rows.reduce((s, r) => s + (r.confidence_score ?? 0), 0) / rows.length : 0;
  return {
    ...base,
    platform: result.platform ?? platform,
    url: best.url,
    kind: best.kind,
    linkText: best.text,
    outcome: result.status + (result.reasonCode ? ` (${result.reasonCode})` : ''),
    detectionTier: result.detectionTier ?? null,
    message: result.message ?? null,
    passed: rows.length >= 1 && avg >= profile.passBar,
    rows: rows.slice(0, 10).map(r => ({ title: r.title, start_time: r.start_time, end_time: r.end_time, venue_name: r.venue_name ?? null, source_url: r.source_url })),
    rowCount: rows.length,
  };
}

async function runPool(items, worker, size) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = await worker(items[i]);
      } catch (err) {
        results[i] = { venue_id: items[i].id, venue: items[i].name, outcome: 'error', message: err.message };
      }
      const r = results[i];
      console.log(`${r.passed ? '✓' : '·'} ${String(r.venue).slice(0, 38).padEnd(38)} ${String(r.rowCount ?? '').padStart(3)} ${r.kind ?? ''} ${r.outcome}${r.platform ? ` [${r.platform}]` : ''}${r.url ? ` ${r.url}` : ''}`);
    }
  }));
  return results;
}

const db = getDb();
let candidates = [];
for (const m of markets) candidates.push(...await loadCandidates(db, m));
// Venues with event history first — they're the likeliest to publish a calendar.
candidates.sort((a, b) => (b.lifetime_event_count ?? 0) - (a.lifetime_event_count ?? 0) || a.id - b.id);
const totalEligible = candidates.length;
candidates = candidates.slice(0, limit);

console.log(`[${profileName}] ${totalEligible} ${profile.label} venue(s) with a website and no source yet; checking ${candidates.length}${commit ? '' : ' (dry run)'}…\n`);
const results = await runPool(candidates, evaluate, CONCURRENCY);

const tally = {};
const platforms = {};
for (const r of results) {
  const key = r.passed ? 'passed' : (r.outcome?.split(' ')[0] ?? 'unknown');
  tally[key] = (tally[key] ?? 0) + 1;
  const p = r.platform ?? 'unrecognized';
  platforms[p] = (platforms[p] ?? 0) + 1;
}
console.log('\nSummary:', JSON.stringify(tally));
console.log('Platforms:', JSON.stringify(platforms));
console.log(`Rows from passing sources: ${results.filter(r => r.passed).reduce((s, r) => s + r.rowCount, 0)}`);

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const reportPath = path.join(ROOT, 'logs', `discover-${profileName}-sources-${stamp}.json`);
fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, JSON.stringify({ createdAt: new Date().toISOString(), profile: profileName, totalEligible, results }, null, 2));
console.log(`Report: ${path.relative(process.cwd(), reportPath)}`);

if (!commit) {
  console.log('Dry run — nothing written. Re-run with --commit to save passing sources as candidates.');
  process.exit(0);
}

let saved = 0;
for (const r of results.filter(x => x.passed)) {
  try {
    await insertSource(db, {
      url: r.url, market: r.market, venueId: r.venue_id, contentKind: r.kind,
      fallbackCategoryHints: profile.fallbackCategoryHints,
    });
    saved++;
  } catch (err) {
    console.warn(`could not save ${r.url}: ${err.message}`);
  }
}
console.log(`Saved ${saved} candidate source(s) — review and promote with supabase/reviews/event_sources_review.sql.`);
process.exit(0);
