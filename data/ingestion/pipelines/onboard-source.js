// CLI entry point:
//   node pipelines/onboard-source.js <url> [market]
//     [--kind=events|exhibitions] [--render=http|headless]
//     [--venue-id=<id>] [--dry-run]
//
// Runs the same detect -> extract -> validate pipeline as the recurring
// genericurl scraper, but ONCE, against a brand-new candidate URL, and
// prints what it found. On a quality bar (>=1 valid row, average confidence
// >=0.6) it saves the URL into event_sources — always as 'candidate', never
// 'active' — so a human decides whether to actually start checking it on
// the nightly schedule (see supabase/reviews/event_sources_review.sql).
// This is deliberately a separate entry point from genericurl/index.js's
// fetchEvents(): onboarding a URL and re-checking an already-trusted one
// are different operations with different consequences for getting it
// wrong (a bad onboard just doesn't get saved; a bad recurring check could
// otherwise silently insert junk into the daily pipeline).
//
// `market` is optional and defaults to 'nyc' — every call site predating
// the Metro Detroit expansion keeps working unchanged.
//
// --kind=exhibitions   museum/gallery "Exhibitions"/"On view" page (see
//                      genericurl/pipeline.js processExhibitions)
// --render=headless    render through Apify (bot-walled or JS-only sites);
//                      also stores min_recheck_hours=168 so it re-renders
//                      about weekly, not nightly
// --venue-id=<id>      pin rows to this venue (venues.id)
// --dry-run            print what would be extracted; write nothing

import 'dotenv/config';
import { getDb } from '../db/supabase.js';
import { getSourceByUrl, insertSource } from '../db/eventSources.js';
import { processSource } from '../scrapers/genericurl/pipeline.js';
import { DEFAULT_MARKET_SLUG, isMarketSlug } from '../config/markets.js';

const HEADLESS_RECHECK_HOURS = 168;

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (const a of argv) {
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      flags[k] = v ?? true;
    } else {
      positional.push(a);
    }
  }
  return { flags, positional };
}

const { flags, positional } = parseArgs(process.argv.slice(2));
const [url, marketArg] = positional;
if (!url) {
  console.error('Usage: node pipelines/onboard-source.js <url> [market] [--kind=events|exhibitions] [--render=http|headless] [--venue-id=<id>] [--dry-run]');
  process.exit(1);
}
if (marketArg && !isMarketSlug(marketArg)) {
  console.error(`Unknown market "${marketArg}" — expected one of: nyc, metro-detroit`);
  process.exit(1);
}
const market = marketArg ?? DEFAULT_MARKET_SLUG;
const kind = flags.kind ?? 'events';
const render = flags.render ?? 'http';
const dryRun = Boolean(flags['dry-run']);
if (!['events', 'exhibitions'].includes(kind)) { console.error(`--kind must be events or exhibitions`); process.exit(1); }
if (!['http', 'headless'].includes(render)) { console.error(`--render must be http or headless`); process.exit(1); }

const db = getDb();

let venue = null;
const venueId = flags['venue-id'] ? Number(flags['venue-id']) : null;
if (venueId) {
  const { data, error } = await db.from('venues').select('id, name, address').eq('id', venueId).maybeSingle();
  if (error || !data) { console.error(`Venue ${venueId} not found${error ? `: ${error.message}` : ''}`); process.exit(1); }
  venue = { name: data.name, address: data.address };
  console.log(`Pinned to venue ${venueId}: ${data.name} (${data.address})`);
}

const existing = await getSourceByUrl(db, url);
if (existing && !dryRun) {
  console.log(`Already onboarded — status '${existing.status}', last checked ${existing.last_checked_at ?? 'never'}.`);
  console.log(`See supabase/reviews/event_sources_review.sql to change its status.`);
  process.exit(0);
}

console.log(`Checking ${url} (${kind}, ${render})…`);
const result = await processSource(
  { url, render_mode: render, content_kind: kind, market, venue },
  { llmBudget: { used: 0, max: 10 }, db },
);

console.log(`\nResult: ${result.status}${result.reasonCode ? ` (${result.reasonCode})` : ''}${result.message ? ` — ${result.message}` : ''}`);
console.log(`Detection tier: ${result.detectionTier ?? 'n/a'}, render mode: ${result.renderMode ?? 'n/a'}`);
console.log(`Rows found: ${result.rows?.length ?? 0}`);

if (render === 'http' && (result.reasonCode === 'blocked' || result.reasonCode === 'render_unsupported')) {
  console.log(`\nThe site refused a plain fetch${result.httpStatus ? ` (HTTP ${result.httpStatus})` : ''}. Try again with --render=headless (Apify, needs APIFY_TOKEN).`);
}

if (result.rows?.length) {
  for (const row of result.rows.slice(0, 8)) {
    const when = row.event_kind === 'exhibition'
      ? `${row.start_time?.slice(0, 10)} → ${row.end_time?.slice(0, 10)}${row.start_inferred ? ' (start = first seen)' : ''}`
      : row.start_time;
    const price = row.is_free === 'true' ? 'free' : (row.price_text ?? 'price unknown');
    console.log(`  - "${row.title}" @ ${when} (${row.venue_name ?? 'no venue'}), ${price}, image=${row.image_url ? 'yes' : 'no'}, confidence=${(row.confidence_score ?? 0).toFixed(2)}`);
    console.log(`      ${row.source_url}`);
  }
  if (result.rows.length > 8) console.log(`  … and ${result.rows.length - 8} more`);
}

const avgConfidence = result.rows?.length
  ? result.rows.reduce((sum, r) => sum + (r.confidence_score ?? 0), 0) / result.rows.length
  : 0;
const meetsQualityBar = (result.rows?.length ?? 0) >= 1 && avgConfidence >= 0.6;

if (dryRun) {
  console.log(`\nDry run — nothing written. Quality bar ${meetsQualityBar ? 'met' : 'NOT met'} (avg confidence ${avgConfidence.toFixed(2)}).`);
  process.exit(0);
}

if (!meetsQualityBar) {
  console.log(
    `\nDoes not meet the quality bar for saving (needs >=1 row and average confidence >=0.6; got ` +
    `${result.rows?.length ?? 0} row(s) at ${avgConfidence.toFixed(2)}). Not saved — nothing was written.`
  );
  process.exit(0);
}

const source = await insertSource(db, {
  url,
  market,
  venueId,
  contentKind: kind,
  renderMode: result.renderMode === 'headless' ? 'headless' : render,
  minRecheckHours: (result.renderMode === 'headless' || render === 'headless') ? HEADLESS_RECHECK_HOURS : null,
});
console.log(`\nSaved as event_sources.id=${source.id}, status='candidate', market='${market}'.`);
console.log(`It will NOT be checked by the nightly scraper until promoted to 'active' — see supabase/reviews/event_sources_review.sql.`);
