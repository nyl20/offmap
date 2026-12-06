// Phase 2 of the museum/gallery coverage push: finds exhibitions/events
// pages on the websites of Visual Arts & Museums venues we already have,
// test-extracts each one, and (with --commit) registers the ones that work
// as 'candidate' event_sources pinned to their venue — for a person to
// promote via supabase/reviews/event_sources_review.sql.
//
//   node pipelines/discover-art-sources.js --limit=50                 # dry run, NYC + Detroit
//   node pipelines/discover-art-sources.js --market=metro-detroit --limit=50
//   node pipelines/discover-art-sources.js --limit=200 --commit
//
// Per venue (one source max, to keep LLM spend bounded):
//   1. plain-fetch venues.website_url
//   2. rank same-site links: "exhibitions / on view / current" first, then
//      "events / calendar / programs"; skip archive/past/shop/ticket links
//   3. run the genericurl pipeline on the best link (dry: no detail-page
//      enrichment, LLM budget 2)
//   4. passes = >=1 valid row and average confidence >= 0.6
//
// Sites that refuse a plain fetch are reported as "needs headless" and NOT
// rendered — Apify renders cost money, so those are a per-site decision
// (add them to config/art-sources.json with render: headless).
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
const CATEGORY = 'Visual Arts & Museums';
const CONCURRENCY = 4;

const flags = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => {
  const [k, v] = a.slice(2).split('=');
  return [k, v ?? true];
}));
const commit = Boolean(flags.commit);
const limit = Number(flags.limit ?? 50);
const markets = flags.market ? [flags.market] : ['nyc', 'metro-detroit'];

const EXHIBITION_RE = /\b(exhibitions?|on[\s-]view|current(?:ly)?[\s-](?:on[\s-]view|exhibitions?|shows?)|now[\s-]showing|shows)\b/i;
const EVENTS_RE = /\b(events?|calendar|programs?|programming|what'?s[\s-]on|happenings)\b/i;
const SKIP_RE = /\b(past|archive|previous|virtual|online|digital|shop|store|ticket|donat|member|press|rent|private[\s-]events?|venue[\s-]hire|careers?|jobs|login|cart|newsletter|subscribe)\b/i;

function sameSite(a, b) {
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return null; } };
  return host(a) && host(a) === host(b);
}

export function rankLinks(html, baseUrl) {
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
    if (SKIP_RE.test(haystack) || href.search.length > 40) return;
    let kind = null;
    let score = 0;
    if (EXHIBITION_RE.test(haystack)) { kind = 'exhibitions'; score = 10; }
    else if (EVENTS_RE.test(haystack)) { kind = 'events'; score = 5; }
    if (!kind) return;
    // Shallow paths are listing pages; deep ones are usually one item.
    score -= href.pathname.split('/').filter(Boolean).length;
    if (/current|on[\s-]view/i.test(haystack)) score += 2;
    const prev = seen.get(url);
    if (!prev || prev.score < score) seen.set(url, { url, kind, text, score });
  });
  return [...seen.values()].sort((a, b) => b.score - a.score);
}

async function loadCandidates(db, market) {
  const { data: sources, error: srcErr } = await db.from('event_sources').select('venue_id, url');
  if (srcErr) throw new Error(srcErr.message);
  const linkedVenues = new Set((sources ?? []).map(s => s.venue_id).filter(Boolean));
  const linkedHosts = new Set((sources ?? []).map(s => { try { return new URL(s.url).hostname.replace(/^www\./, ''); } catch { return null; } }).filter(Boolean));

  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('venues')
      .select('id, name, address, website_url, lifetime_event_count')
      .eq('market', market)
      .eq('can_display', true)
      .contains('categories', [CATEGORY])
      .not('website_url', 'is', null)
      .order('id')
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const v of data ?? []) {
      if (linkedVenues.has(v.id)) continue;
      let host;
      try { host = new URL(v.website_url).hostname.replace(/^www\./, ''); } catch { continue; }
      // Social profiles and link-in-bio pages aren't a venue's own site.
      if (/(instagram|facebook|linktr\.ee|twitter|x\.com|tiktok|yelp|google)\./i.test(host)) continue;
      if (linkedHosts.has(host)) continue;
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
  if ([403, 418, 429, 503].includes(home.status) || (home.status === 202 && home.html.length < 1000)) {
    return { ...base, outcome: 'needs_headless', message: `HTTP ${home.status}` };
  }
  if (!home.ok) return { ...base, outcome: 'unreachable', message: `HTTP ${home.status}` };

  const links = rankLinks(home.html, home.finalUrl);
  const best = links[0];
  if (!best) return { ...base, outcome: 'no_listing_link' };

  const result = await processSource(
    { url: best.url, render_mode: 'http', content_kind: best.kind, market: venue.market, venue: { name: venue.name, address: venue.address } },
    { llmBudget: { used: 0, max: 2 }, enrichDetails: false, allowRender: false },
  );
  const rows = result.rows ?? [];
  const avg = rows.length ? rows.reduce((s, r) => s + (r.confidence_score ?? 0), 0) / rows.length : 0;
  return {
    ...base,
    url: best.url,
    kind: best.kind,
    linkText: best.text,
    outcome: result.status + (result.reasonCode ? ` (${result.reasonCode})` : ''),
    message: result.message ?? null,
    passed: rows.length >= 1 && avg >= 0.6,
    rows: rows.slice(0, 10).map(r => ({ title: r.title, start_time: r.start_time, end_time: r.end_time, source_url: r.source_url })),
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
      console.log(`${r.passed ? '✓' : '·'} ${String(r.venue).slice(0, 38).padEnd(38)} ${String(r.rowCount ?? '').padStart(3)} ${r.kind ?? ''} ${r.outcome}${r.url ? ` ${r.url}` : ''}`);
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

console.log(`${totalEligible} VAM venue(s) with a website and no source yet; checking ${candidates.length}${commit ? '' : ' (dry run)'}…\n`);
const results = await runPool(candidates, evaluate, CONCURRENCY);

const tally = {};
for (const r of results) {
  const key = r.passed ? 'passed' : (r.outcome?.split(' ')[0] ?? 'unknown');
  tally[key] = (tally[key] ?? 0) + 1;
}
console.log('\nSummary:', JSON.stringify(tally));
console.log(`Rows from passing sources: ${results.filter(r => r.passed).reduce((s, r) => s + r.rowCount, 0)}`);

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const reportPath = path.join(ROOT, 'logs', `discover-art-sources-${stamp}.json`);
fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, JSON.stringify({ createdAt: new Date().toISOString(), totalEligible, results }, null, 2));
console.log(`Report: ${path.relative(process.cwd(), reportPath)}`);

if (!commit) {
  console.log('Dry run — nothing written. Re-run with --commit to save passing sources as candidates.');
  process.exit(0);
}

let saved = 0;
for (const r of results.filter(x => x.passed)) {
  try {
    await insertSource(db, { url: r.url, market: r.market, venueId: r.venue_id, contentKind: r.kind });
    saved++;
  } catch (err) {
    console.warn(`could not save ${r.url}: ${err.message}`);
  }
}
console.log(`Saved ${saved} candidate source(s) — review and promote with supabase/reviews/event_sources_review.sql.`);
