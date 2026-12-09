// Seeds a hand-curated source list (config/*-sources.json) into
// event_sources, so the nightly genericurl scraper starts pulling it.
//
//   node pipelines/seed-sources.js --config=config/bookstore-sources.json            # dry run: extract every source, write nothing
//   node pipelines/seed-sources.js --config=… --only=literati,rabbit                  # subset (substring of url or label)
//   node pipelines/seed-sources.js --config=… --skip-headless                         # dry run without paid Apify renders
//   node pipelines/seed-sources.js --config=… --commit                                # extract, then insert passing sources as 'active'
//   node pipelines/seed-sources.js --config=… --commit --from-report=logs/<report>.json[,<later>.json]
//                                                                                     # insert what an earlier dry run passed, no re-extraction
//
// npm aliases: `seed-art-sources` (config/art-sources.json) and
// `seed-bookstore-sources` (config/bookstore-sources.json).
//
// Config file shape:
//   {
//     "defaults": { "headless_recheck_hours": 168, "fallback_category_hints": [] },   // optional
//     "sources": [{ url, kind: events|exhibitions, render: http|headless, market,
//                   venue_id (venues.id or null), label,
//                   venue?: { name, address, categories?, sub_categories? },
//                   min_recheck_hours?, fallback_category_hints? }]
//   }
// venue_id pins the source's rows to that venue (genericurl applyPinnedVenue).
// For a place we have no venue row for yet, give `venue` instead: the dry
// run pins to it as-is, and --commit creates it through db/funnel.js
// upsertVenue (the same path any scraped event's venue takes) and pins the
// new id. With neither, rows carry whatever location the page gives them.
//
// Unlike pipelines/onboard-source.js (which always saves as 'candidate'),
// --commit inserts sources as 'active': the list is hand-curated, each
// entry's venue is pinned explicitly, and the dry run's output is the human
// review. A source must still pass the same bar (>=1 valid row, average
// confidence >=0.5) to be inserted.
//
// Every run writes a JSON report to logs/ with each source's extracted rows,
// their categories (as classify.js would assign them) and review status.
//
// Requires supabase/migrations_archive/20261203000000_add_exhibitions.sql
// (content_kind / min_recheck_hours), and for a config with
// fallback_category_hints, 20261214000000_bookstore_sources.sql, before --commit.

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDb } from '../db/supabase.js';
import { getSourceByUrl, insertSource } from '../db/eventSources.js';
import { classifyRow, upsertVenue } from '../db/funnel.js';
import { processSource } from '../scrapers/genericurl/pipeline.js';
import { needsVenueResolution, resolveRowVenue } from '../scrapers/genericurl/index.js';
import { loadVenueIndex, streetKey } from '../scrapers/lib/venueResolve.js';
import { geocodeVenueById } from '../geocoding/mapbox.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CONCURRENCY = 4;

const flags = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => {
  const [k, v] = a.slice(2).split('=');
  return [k, v ?? true];
}));
const commit = Boolean(flags.commit);

if (!flags.config || flags.config === true) {
  console.error('Usage: node pipelines/seed-sources.js --config=config/<name>-sources.json [--only=…] [--skip-headless] [--commit [--from-report=…]]');
  process.exit(1);
}
const configPath = path.resolve(ROOT, String(flags.config));
const configName = path.basename(configPath, '.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const defaults = {
  headless_recheck_hours: 168,
  fallback_category_hints: [],
  ...(config.defaults ?? {}),
};

let entries = config.sources;
if (flags.only) {
  // Comma-separated substrings of url or label: --only=guggenheim,frick
  const needles = String(flags.only).toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  entries = entries.filter(e => needles.some(n => e.url.toLowerCase().includes(n) || e.label.toLowerCase().includes(n)));
}
if (flags['skip-headless']) entries = entries.filter(e => e.render !== 'headless');

const db = getDb();

const hintsFor = entry => entry.fallback_category_hints ?? defaults.fallback_category_hints;

// Same bar genericurl/index.js uses for a venue-pinned source's rows to be
// displayable (0.5) — a museum's own programs listing often has no
// per-item description, which alone costs 0.1 of the 0.6 LLM base score.
function passes(rows) {
  if (!rows?.length) return false;
  const avg = rows.reduce((s, r) => s + (r.confidence_score ?? 0), 0) / rows.length;
  return avg >= 0.5;
}

async function loadVenue(id) {
  const { data, error } = await db.from('venues').select('id, name, address').eq('id', id).maybeSingle();
  if (error) throw new Error(`venue ${id}: ${error.message}`);
  return data;
}

const venueIndexes = new Map();
async function venueIndexFor(market) {
  if (!venueIndexes.has(market)) venueIndexes.set(market, loadVenueIndex(db, market));
  return venueIndexes.get(market);
}

async function evaluate(entry) {
  const venue = entry.venue_id ? await loadVenue(entry.venue_id) : (entry.venue ?? null);
  if (entry.venue_id && !venue) return { ...entry, outcome: 'venue_not_found', rows: [], passed: false };
  const existing = await getSourceByUrl(db, entry.url);
  if (existing) return { ...entry, outcome: `already_registered (${existing.status})`, rows: [], passed: false };

  const t0 = Date.now();
  const result = await processSource(
    { url: entry.url, render_mode: entry.render, content_kind: entry.kind, market: entry.market, venue: venue ? { name: venue.name, address: venue.address } : null },
    { llmBudget: { used: 0, max: 5 }, db, allowRender: !flags['skip-headless'] },
  );
  const pinned = venue?.address ? venue : null;
  const index = (result.rows ?? []).some(r => needsVenueResolution(r, pinned)) ? await venueIndexFor(entry.market) : null;
  const rows = (result.rows ?? []).map(r => resolveRowVenue(r, index, pinned));
  return {
    ...entry,
    venue: venue?.name ?? null,
    outcome: result.status + (result.reasonCode ? ` (${result.reasonCode})` : ''),
    message: result.message ?? null,
    detectionTier: result.detectionTier ?? null,
    platform: result.platform ?? null,
    renderMode: result.renderMode ?? entry.render,
    llmDrops: result.llmDrops ?? null,
    seconds: Math.round((Date.now() - t0) / 1000),
    passed: passes(rows),
    rows: rows.map(r => {
      const c = classifyRow({ ...r, fallback_category_hints: hintsFor(entry) });
      return {
        title: r.title,
        start_time: r.start_time,
        end_time: r.end_time,
        start_inferred: r.start_inferred ?? false,
        venue_name: r.venue_name ?? null,
        venue_address: r.venue_address ?? null,
        source_url: r.source_url,
        ticket_url: r.ticket_url ?? null,
        image_url: r.image_url ?? null,
        has_description: Boolean(r.description),
        confidence: r.confidence_score,
        categories: c.categories,
        sub_categories: c.subCategories,
        needs_review: r.review_status === 'needs_review' || Boolean(r.pinned_name_borrowed),
      };
    }),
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
        results[i] = { ...items[i], outcome: 'error', message: err.message, rows: [], passed: false };
      }
      const r = results[i];
      const via = r.detectionTier ? ` via ${r.detectionTier}${r.platform ? `/${r.platform}` : ''}` : '';
      console.log(`${r.passed ? '✓' : '✗'} ${r.label.padEnd(40)} ${String(r.rows.length).padStart(3)} rows  ${r.outcome}${via}${r.message ? ` — ${r.message}` : ''}`);
    }
  }));
  return results;
}

let results;
if (flags['from-report']) {
  // Comma-separated reports allowed; a later report's result for the same
  // URL replaces an earlier one (e.g. a re-run of just the sources that
  // failed the first time).
  const byUrl = new Map();
  for (const file of String(flags['from-report']).split(',')) {
    const report = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), file.trim()), 'utf8'));
    for (const r of report.results) byUrl.set(r.url, r);
  }
  const wanted = new Map(entries.map(e => [e.url, e]));
  // Config fields (hints, recheck hours) come from the current config, not
  // the report, so they can be adjusted between the dry run and --commit.
  results = [...byUrl.values()].filter(r => wanted.has(r.url)).map(r => ({ ...r, ...wanted.get(r.url), passed: r.passed, renderMode: r.renderMode }));
  console.log(`Using ${results.length} result(s) from ${flags['from-report']} (no re-extraction)`);
} else {
  console.log(`${commit ? 'Seeding' : 'Dry run over'} ${entries.length} source(s) from ${path.relative(ROOT, configPath)}…\n`);
  results = await runPool(entries, evaluate, CONCURRENCY);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const reportPath = path.join(ROOT, 'logs', `seed-${configName}-${stamp}.json`);
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify({ createdAt: new Date().toISOString(), config: path.relative(ROOT, configPath), results }, null, 2));
  console.log(`\nReport: ${path.relative(process.cwd(), reportPath)}`);
}

const passed = results.filter(r => r.passed);
const passedRows = passed.flatMap(r => r.rows ?? []);
console.log(`\n${passed.length}/${results.length} source(s) passed, ${passedRows.length} row(s) between them.`);
if (passedRows.length) {
  const uncategorized = passedRows.filter(r => !r.categories?.length).length;
  const byCategory = {};
  for (const r of passedRows) for (const c of r.categories ?? []) byCategory[c] = (byCategory[c] ?? 0) + 1;
  console.log(`Categories: ${JSON.stringify(byCategory)}; uncategorized ${uncategorized}/${passedRows.length}; needs_review ${passedRows.filter(r => r.needs_review).length}`);
}

if (!commit) {
  console.log('Dry run — nothing written. Re-run with --commit (optionally --from-report=<report>) to insert passing sources as active.');
  process.exit(0);
}

let inserted = 0;
for (const r of passed) {
  const existing = await getSourceByUrl(db, r.url);
  if (existing) { console.log(`skip ${r.url} — already registered (${existing.status})`); continue; }
  const headless = r.renderMode === 'headless' || r.render === 'headless';
  let venueId = r.venue_id ?? null;
  if (!venueId && r.venue?.name && r.venue?.address) {
    // Never create a second venue at an address we already have one for —
    // the existing row may just be named differently ("Book Club" for Book
    // Club Bar, OSM's "McnNally Jackson"). Pin it via venue_id instead.
    const atAddress = (await venueIndexFor(r.market)).get(streetKey(r.venue.address)) ?? [];
    if (atAddress.length) {
      console.log(`skip ${r.label} — venue(s) already at ${r.venue.address}: ${atAddress.map(v => `${v.id} "${v.name}"`).join(', ')}; set venue_id in the config`);
      continue;
    }
    venueId = await upsertVenue(db, {
      venue_name: r.venue.name,
      venue_address: r.venue.address,
      venue_website_url: new URL(r.url).origin,
      market: r.market,
    }, { categories: r.venue.categories ?? ['Shopping'], subCategories: r.venue.sub_categories ?? ['Books'] });
    console.log(`+ venues.id=${venueId} ${r.venue.name} (${r.venue.address})`);
    // A new venue only displays once it has a location; geocode it now
    // rather than waiting for the next full scrape's geocoding pass.
    await geocodeVenueById(venueId).catch(err => console.warn(`  geocode ${venueId} failed: ${err.message} (the nightly geocode pass will retry)`));
  }
  const source = await insertSource(db, {
    url: r.url,
    market: r.market,
    venueId,
    status: 'active',
    contentKind: r.kind,
    renderMode: headless ? 'headless' : 'http',
    minRecheckHours: r.min_recheck_hours ?? (headless ? defaults.headless_recheck_hours : null),
    fallbackCategoryHints: hintsFor(r),
  });
  inserted++;
  console.log(`+ event_sources.id=${source.id} ${r.label} (${r.kind}, ${headless ? 'headless' : 'http'})`);
}
console.log(`\nInserted ${inserted} active source(s). Run \`npm run scrape:genericurl\` to ingest them now, or wait for the nightly run.`);
process.exit(0);
