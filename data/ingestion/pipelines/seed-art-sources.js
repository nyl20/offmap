// Seeds the hand-curated museum/gallery sources in config/art-sources.json
// into event_sources, so the nightly genericurl scraper starts pulling
// their exhibitions and programs.
//
//   node pipelines/seed-art-sources.js                 # dry run: extract every source, write nothing
//   node pipelines/seed-art-sources.js --only=whitney  # subset (substring of url or label)
//   node pipelines/seed-art-sources.js --skip-headless # dry run without paid Apify renders
//   node pipelines/seed-art-sources.js --commit        # extract, then insert passing sources as 'active'
//   node pipelines/seed-art-sources.js --commit --from-report=logs/seed-art-sources-<ts>.json[,<later>.json]
//                                                      # insert what an earlier dry run passed, no re-extraction
//
// Unlike pipelines/onboard-source.js (which always saves as 'candidate'),
// --commit inserts sources as 'active': this list is hand-curated, each
// entry's venue is pinned explicitly, and the dry run's output is the human
// review. A source must still pass the same bar (>=1 valid row, average
// confidence >=0.5, the venue-pinned display bar) to be inserted.
//
// Every run writes a JSON report to logs/ with each source's extracted rows.
//
// Requires supabase/migrations/20261203000000_add_exhibitions.sql to be
// applied before --commit (content_kind / min_recheck_hours columns).

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDb } from '../db/supabase.js';
import { getSourceByUrl, insertSource } from '../db/eventSources.js';
import { processSource } from '../scrapers/genericurl/pipeline.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const HEADLESS_RECHECK_HOURS = 168;
const CONCURRENCY = 4;

const flags = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => {
  const [k, v] = a.slice(2).split('=');
  return [k, v ?? true];
}));
const commit = Boolean(flags.commit);

const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/art-sources.json'), 'utf8'));
let entries = config.sources;
if (flags.only) {
  // Comma-separated substrings of url or label: --only=guggenheim,frick
  const needles = String(flags.only).toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  entries = entries.filter(e => needles.some(n => e.url.toLowerCase().includes(n) || e.label.toLowerCase().includes(n)));
}
if (flags['skip-headless']) entries = entries.filter(e => e.render !== 'headless');

const db = getDb();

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

async function evaluate(entry) {
  const venue = await loadVenue(entry.venue_id);
  if (!venue) return { ...entry, outcome: 'venue_not_found', rows: [] };
  const existing = await getSourceByUrl(db, entry.url);
  if (existing) return { ...entry, outcome: `already_registered (${existing.status})`, rows: [] };

  const t0 = Date.now();
  const result = await processSource(
    { url: entry.url, render_mode: entry.render, content_kind: entry.kind, market: entry.market, venue: { name: venue.name, address: venue.address } },
    { llmBudget: { used: 0, max: 5 }, db, allowRender: !flags['skip-headless'] },
  );
  return {
    ...entry,
    venue: venue.name,
    outcome: result.status + (result.reasonCode ? ` (${result.reasonCode})` : ''),
    message: result.message ?? null,
    detectionTier: result.detectionTier ?? null,
    renderMode: result.renderMode ?? entry.render,
    seconds: Math.round((Date.now() - t0) / 1000),
    passed: passes(result.rows),
    rows: (result.rows ?? []).map(r => ({
      title: r.title,
      start_time: r.start_time,
      end_time: r.end_time,
      start_inferred: r.start_inferred ?? false,
      source_url: r.source_url,
      image_url: r.image_url ?? null,
      has_description: Boolean(r.description),
      confidence: r.confidence_score,
    })),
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
      console.log(`${r.passed ? '✓' : '✗'} ${r.label.padEnd(40)} ${String(r.rows.length).padStart(3)} rows  ${r.outcome}${r.message ? ` — ${r.message}` : ''}`);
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
  const wanted = new Set(entries.map(e => e.url));
  results = [...byUrl.values()].filter(r => wanted.has(r.url));
  console.log(`Using ${results.length} result(s) from ${flags['from-report']} (no re-extraction)`);
} else {
  console.log(`${commit ? 'Seeding' : 'Dry run over'} ${entries.length} source(s)…\n`);
  results = await runPool(entries, evaluate, CONCURRENCY);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const reportPath = path.join(ROOT, 'logs', `seed-art-sources-${stamp}.json`);
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify({ createdAt: new Date().toISOString(), results }, null, 2));
  console.log(`\nReport: ${path.relative(process.cwd(), reportPath)}`);
}

const passed = results.filter(r => r.passed);
const totalRows = passed.reduce((s, r) => s + r.rows.length, 0);
console.log(`\n${passed.length}/${results.length} source(s) passed, ${totalRows} row(s) between them.`);

if (!commit) {
  console.log('Dry run — nothing written. Re-run with --commit (optionally --from-report=<report>) to insert passing sources as active.');
  process.exit(0);
}

let inserted = 0;
for (const r of passed) {
  const existing = await getSourceByUrl(db, r.url);
  if (existing) { console.log(`skip ${r.url} — already registered (${existing.status})`); continue; }
  const headless = r.renderMode === 'headless' || r.render === 'headless';
  const source = await insertSource(db, {
    url: r.url,
    market: r.market,
    venueId: r.venue_id,
    status: 'active',
    contentKind: r.kind,
    renderMode: headless ? 'headless' : 'http',
    minRecheckHours: headless ? HEADLESS_RECHECK_HOURS : null,
  });
  inserted++;
  console.log(`+ event_sources.id=${source.id} ${r.label} (${r.kind}, ${headless ? 'headless' : 'http'})`);
}
console.log(`\nInserted ${inserted} active source(s). Run \`npm run scrape:genericurl\` to ingest them now, or wait for the nightly run.`);
