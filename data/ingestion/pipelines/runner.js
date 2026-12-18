import { getDb } from '../db/supabase.js';
import { DEFAULT_MARKET_SLUG, isMarketSlug, getMarket } from '../config/markets.js';
import { upsertVenue, insertEvent, classifyRow, purgePastEvents, purgeOrphanedTemporaryVenues, recomputeCanDisplay, recomputeDuplicateGroups, recomputeCompletenessScores, recomputeVenueCompletenessScores, mergeDuplicateVenues, recomputeVenuePermanence, recomputeVenueHostOnly, recomputeVenueCanDisplay, refreshVenueLiveEventCounts, mergeCrossNameDuplicateVenues, queueLowConfidenceVenueDuplicates } from '../db/funnel.js';
import { geocodePendingVenues, backfillNeighborhoods, backfillAddressDetails } from '../geocoding/mapbox.js';
import { enrichVenuesFromWebsite } from '../db/enrich-venues.js';
import { checkVenueClosures } from '../db/venue-closure.js';
import { classifyVenuePoiTypes } from '../db/venue-poi-type.js';
import { enrichBareVenues } from '../db/venue-bare-enrich.js';
import { enforceVenueKindCategories } from '../db/venue-kind-categories.js';
import { runSubmissionChecks, followUpApprovedSubmissions } from '../db/submission-checks.js';
import { isExcludedAudience, isIrrelevantVenueName, isCanceledEvent, isNonEventListing, normalizeEventTimes, validateImageUrl } from '../scrapers/utils.js';
import { removeCanceledEvent } from '../db/canceled-events.js';
import * as reddit        from '../scrapers/reddit.js';
import * as bbg           from '../scrapers/bbg.js';
import * as moma          from '../scrapers/moma.js';
import * as timeout       from '../scrapers/timeout.js';
import * as theskint      from '../scrapers/theskint.js';
import * as untappedcities from '../scrapers/untappedcities.js';
import * as luma          from '../scrapers/luma.js';
import * as eventbrite      from '../scrapers/eventbrite.js';
import * as dice            from '../scrapers/dice.js';
import * as thrillist       from '../scrapers/thrillist.js';
import * as donyc           from '../scrapers/donyc.js';
import * as nycparks        from '../scrapers/nycparks.js';
import * as residentadvisor from '../scrapers/residentadvisor.js';
import * as brooklynmuseum  from '../scrapers/brooklynmuseum.js';
import * as met             from '../scrapers/met.js';
import * as museums         from '../scrapers/museums.js';
import * as icp             from '../scrapers/icp.js';
import * as bureau          from '../scrapers/bureau.js';
import * as easternmarket   from '../scrapers/easternmarket.js';
import * as dia             from '../scrapers/dia.js';
import * as umma            from '../scrapers/umma.js';
import * as galleriesnow     from '../scrapers/galleriesnow.js';
import * as localSpots      from '../scrapers/local-spots.js';
import * as genericurl        from '../scrapers/genericurl/index.js';

// instagram — paused, deliberately NOT imported here (previously an
// unconditional `import * as instagram from '../scrapers/instagram.js'`
// stayed in this file even while unregistered below, and its transitive
// top-level code path — Groq client construction in
// scrapers/instagram/parseEvent.js — crashed this entire pipeline before
// GROQ_API_KEY was set, taking recomputeVenueCanDisplay and every other
// tail stage down with it; see logs/scrape.log 2026-08-29). Code is intact
// and functional (Apify fetch → Groq structured extraction on captions); to
// resume, add back `import * as instagram from '../scrapers/instagram.js';`
// above AND `instagram` to the array below, and set GROQ_API_KEY in .env.
//
// partiful — paused 2026-12-01: no reliable category source. Partiful
// stopped populating per-event tags on partiful.com/explore (0 of 170 live
// events), so every row arrived with category/tags empty. Checked
// replacements: facet pages (/explore/l/nyc/live-music etc.) cap at 16
// events each, the event page's browseMoreFacet is mostly seasonal
// ("HOLIDAYS"), and curated section titles rotate — together ~61% coverage
// on rotating labels. Scraper code is untouched; to resume, re-add the
// import and `partiful` to the array below.
//
// nycopendata — paused 2026-12-15: it's the city's PERMIT feed (Socrata
// tvpp-9vvx), not an events calendar, and has no category source (event_type
// is "Special Event" for nearly everything, so every row fell back to
// Community & Culture). Live rows included "Forest" (a Long Meadow booking),
// "High School Track Team Practice", "Lawn Closure", "Lawn and Field Crew",
// "Miscellaneous", "Concessions Event", gazebo construction and RC-plane
// field permits. The public items in it (NYRR runs, park stewardship) are
// already in the NYC Parks feed. Code is intact; to resume, re-add
// `import * as nycopendata from '../scrapers/nycopendata.js';` and
// `nycopendata` to the array below.
const SCRAPERS = [
  reddit, bbg, moma, timeout,
  theskint, untappedcities, luma,
  eventbrite, dice, thrillist,
  donyc, nycparks, residentadvisor,
  brooklynmuseum, met, museums, icp, bureau,
  easternmarket, dia, umma,
  galleriesnow,
  localSpots,
  genericurl,
];

// Run logging is bookkeeping only — it must never abort the run. Both of
// these used to throw, and a single dropped connection here (the 4am
// launchd run fires while the Mac is still waking) crashed the whole
// process before geocoding, can_display, and completeness scoring ran:
// 2026-11-30 died in logScrapeRunFinish, 2026-12-01 in logScrapeRunStart.
// db/supabase.js now retries network errors too; this is the backstop.
async function logScrapeRunStart(db, sourceName) {
  try {
    const { data, error } = await db.from('scrape_runs').insert({ source_name: sourceName }).select('id').single();
    if (error) throw new Error(error.message);
    return data.id;
  } catch (err) {
    console.warn(`[runner] logScrapeRunStart(${sourceName}) failed: ${err.message} — continuing without a run log row`);
    return null;
  }
}

async function logScrapeRunFinish(db, runId, { inserted, skipped, errorCount, errorMessage }) {
  if (runId == null) return;
  try {
    const { error } = await db.from('scrape_runs').update({
      finished_at: new Date().toISOString(),
      inserted_count: inserted,
      skipped_count: skipped,
      error_count: errorCount,
      error_message: errorMessage ?? null,
    }).eq('id', runId);
    if (error) throw new Error(error.message);
  } catch (err) {
    console.warn(`[runner] logScrapeRunFinish(run ${runId}) failed: ${err.message}`);
  }
}

// Caps a scraper's fetch phase (network only — not the per-row insert loop,
// which has its own per-row error isolation and legitimately takes a long
// time for big feeds like nycparks). A scraper can export its own
// `fetchTimeoutMs` to override; venue-only scrapers (local-spots' OSM +
// website crawl runs for hours) aren't capped unless they opt in.
const DEFAULT_FETCH_TIMEOUT_MS = 30 * 60 * 1000;

function withTimeout(promise, ms, label) {
  if (!ms) return promise;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 60000)} min`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Isolates one post-scrape maintenance stage so a failure in it (network
// blip, statement timeout — merge_cross_name_duplicate_venues has already
// timed out in production) can't abort the stages after it. Before this,
// the whole tail of runScrapers ran with no error isolation at all, so any
// one stage failing meant recomputeVenueCanDisplay — the function that
// actually enforces the junk-venue display gate — silently never ran; see
// logs/scrape.log for a 10-day streak of runs that never reached it.
async function runStage(label, fn) {
  try {
    return await fn();
  } catch (err) {
    console.error(`[runner] stage "${label}" failed: ${err.message}`);
    return null;
  }
}

export async function runScrapers({ skipGeocode = false, only = null, market = null } = {}) {
  if (market && !isMarketSlug(market)) throw new Error(`runScrapers: unknown market "${market}"`);
  const db        = getDb();
  const fetchedAt = new Date().toISOString();
  const totals    = { inserted: 0, skipped: 0, errors: 0 };
  const targets   = only ? SCRAPERS.filter(s => only.includes(s.name)) : SCRAPERS;
  // A typo'd or renamed scraper in a caller's list (e.g. the tier lists in
  // scripts/run-daily-scrape.sh) would otherwise just silently never run.
  for (const n of only ?? []) {
    if (!SCRAPERS.some(s => s.name === n)) console.warn(`[runner] unknown scraper "${n}" — not in SCRAPERS, ignored`);
  }

  for (const scraper of targets) {
    if (scraper.envKey && !process.env[scraper.envKey]) {
      console.log(`[runner] skipping ${scraper.name} — ${scraper.envKey} not set`);
      continue;
    }

    // Scrapers that don't export `markets` (every NYC-only module) implicitly
    // run once for the default market — identical to pre-Detroit behavior.
    // Only modules confirmed to have a genuine Detroit-side source (luma,
    // eventbrite, residentadvisor, museums, local-spots) export this.
    const marketSlugs = (scraper.markets ?? [DEFAULT_MARKET_SLUG])
      .filter(m => !market || m === market);

    try {
    for (const marketSlug of marketSlugs) {
      // Keeps every existing NYC scrape_runs.source_name value unchanged (no
      // schema migration, no dashboard breakage) — only Detroit runs get a
      // distinguishing suffix.
      const label = marketSlug === DEFAULT_MARKET_SLUG ? scraper.name : `${scraper.name}:${marketSlug}`;

      console.log(`\n[${label}] fetching…`);
      const runId = await logScrapeRunStart(db, label);

      // Venue-only scrapers (e.g. museums.js) supply permanent venue listings,
      // not time-bound events — upsertVenue only, never insertEvent.
      if (scraper.venueOnly) {
        let venues;
        try {
          venues = await withTimeout(scraper.fetchVenues(marketSlug), scraper.fetchTimeoutMs, `${label} fetch`);
        } catch (err) {
          console.error(`[${label}] failed: ${err.message}`);
          totals.errors++;
          await logScrapeRunFinish(db, runId, { inserted: 0, skipped: 0, errorCount: 1, errorMessage: err.message });
          continue;
        }

        console.log(`[${label}] ${venues.length} venues found`);
        const summary = { inserted: 0, skipped: 0, errors: 0 };

        for (const row of venues) {
          row.market = marketSlug;
          if (!row?.venue_name || !row.venue_address) {
            summary.skipped++;
            continue;
          }
          // Street segments, parking lots, veterans posts, playgrounds, and
          // virtual placeholders are never real destinations — drop before
          // they ever become a venue row.
          if (isIrrelevantVenueName(row.venue_name)) {
            summary.skipped++;
            continue;
          }
          try {
            const venueId = await upsertVenue(db, row);
            // OSM already supplies a neighborhood for some venues — write it
            // directly (plain column update, same as backfillNeighborhoods)
            // rather than spending a Mapbox reverse-geocode call on it.
            if (row.neighborhood) {
              const { error: nbError } = await db.from('venues')
                .update({ neighborhood: row.neighborhood })
                .eq('id', venueId)
                .is('neighborhood', null);
              if (nbError) throw new Error(nbError.message);
            }

            // Mark all venueOnly scraper results as permanent establishments and
            // write any enrichment fields the scraper supplied (website, description,
            // image, phone). Always overwrites so re-runs refresh stale data.
            const extra = { is_permanent: true };
            if (row.website_url) extra.website_url = row.website_url;
            if (row.description) extra.description = row.description;
            // Rejects logo/icon/nav images and anything too small to be real
            // photography — see utils.js validateImageUrl. A naive "first
            // <img> on the page" scraper can otherwise hand us a site's nav
            // logo or an ADA accessibility icon as a venue's "photo".
            const validatedImageUrl = await validateImageUrl(row.image_url);
            if (validatedImageUrl) extra.image_url = validatedImageUrl;
            if (row.phone)       extra.phone        = row.phone;
            const { error: extraErr } = await db.from('venues').update(extra).eq('id', venueId);
            if (extraErr) throw new Error(extraErr.message);
            // Record that a venue-level source defines this place (outranks
            // event evidence/legacy; never downgrades curated). upsert_venue
            // reads it to stop event categories accumulating on the venue —
            // see 20261217000000_venue_categories_not_from_events.sql.
            const { error: srcErr } = await db.from('venues')
              .update({ permanence_source: 'venue_scraper' })
              .eq('id', venueId)
              .or('permanence_source.is.null,permanence_source.in.(legacy,evidence,organizer)');
            if (srcErr) throw new Error(srcErr.message);

            summary.inserted++;
          } catch (rowErr) {
            summary.skipped++;
            summary.errors++;
            console.debug(`  [${label}] row skipped: ${rowErr.message}`);
          }
        }

        console.log(`[${label}] ✓ venues upserted=${summary.inserted} skipped=${summary.skipped}`);
        totals.inserted += summary.inserted;
        totals.skipped  += summary.skipped;
        totals.errors   += summary.errors;
        await logScrapeRunFinish(db, runId, {
          inserted: summary.inserted, skipped: summary.skipped, errorCount: summary.errors,
        });
        continue;
      }

      let rows;
      try {
        rows = await withTimeout(
          scraper.fetchEvents(marketSlug),
          scraper.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS,
          `${label} fetch`,
        );
      } catch (err) {
        console.error(`[${label}] failed: ${err.message}`);
        totals.errors++;
        await logScrapeRunFinish(db, runId, { inserted: 0, skipped: 0, errorCount: 1, errorMessage: err.message });
        continue;
      }

      console.log(`[${label}] ${rows.length} events found`);
      if (!rows.length) {
        await logScrapeRunFinish(db, runId, { inserted: 0, skipped: 0, errorCount: 0 });
        continue;
      }

      const summary = { inserted: 0, skipped: 0, errors: 0 };
      let audienceExcluded = 0;
      let canceledRemoved = 0;

      for (const row of rows) {
        // A scraper whose rows span markets (genericurl: each row carries its
        // own event_sources.market) keeps that market; every other row takes
        // the market this pass runs for. Overwriting it unconditionally put
        // every new venue from a Metro Detroit genericurl source in 'nyc',
        // where geocoding then matched same-named New York-area streets.
        if (!isMarketSlug(row.market)) row.market = marketSlug;
        // Validate required fields before inserting
        if (!row?.title || !row.venue_name || !row.venue_address || !row.source_url || !row.start_time) {
          summary.skipped++;
          continue;
        }
        // Naive local timestamps → explicit UTC before anything compares
        // times (the already-over check below, canceled-twin matching) —
        // see normalizeEventTimes in scrapers/utils.js.
        normalizeEventTimes(row, getMarket(row.market)?.timezone);
        // Kids/senior/family-only events are dropped entirely, never inserted.
        if (isExcludedAudience(row.title, row.description)) {
          summary.skipped++;
          audienceExcluded++;
          continue;
        }
        // Blood drives, giveaways, job fairs — services, not outings.
        if (isNonEventListing(row.title)) {
          summary.skipped++;
          continue;
        }
        // Canceled listings are never inserted, and since NYC Parks
        // republishes a canceled event under a new URL, the original
        // still-live listing (and any stored canceled copy) is removed too —
        // see db/canceled-events.js.
        if (isCanceledEvent(row.title, row.source_url)) {
          summary.skipped++;
          canceledRemoved += await removeCanceledEvent(db, row).catch(err => {
            console.debug(`  [${label}] canceled cleanup failed: ${err.message}`);
            return 0;
          });
          continue;
        }
        // Street segments, parking lots, veterans posts, playgrounds, and
        // virtual placeholders are never real destinations — drop the event
        // entirely rather than let it create a junk venue row.
        if (isIrrelevantVenueName(row.venue_name)) {
          summary.skipped++;
          continue;
        }
        // Already-over events are dropped entirely, never inserted. Checked
        // against end_time when the scraper supplied one — a multi-day event
        // (a gallery exhibition, e.g. scrapers/bureau.js) has normally
        // already started by the time it's first scraped, so start_time
        // alone would wrongly treat an event still running as already past;
        // falls back to start_time for the common case of a one-time event
        // with no end_time, where start and "over" are the same moment. Kept
        // in sync with purge_past_events() in
        // supabase/migrations_archive/20261014000000_fix_purge_past_events_end_time.sql,
        // which re-checks the same condition hourly after insert.
        if (new Date(row.end_time ?? row.start_time) < new Date()) {
          summary.skipped++;
          continue;
        }
        try {
          // Rejects logo/icon/nav images and anything too small to be real
          // photography before they ever reach the DB — upsert_venue's
          // COALESCE and insert_event's ON CONFLICT DO NOTHING mean a bad
          // image_url written here is never fixed by a later re-scrape.
          row.venue_image_url = await validateImageUrl(row.venue_image_url);
          row.image_url = await validateImageUrl(row.image_url);
          const classification = classifyRow(row);
          const venueId = await upsertVenue(db, row, classification);
          const inserted = await insertEvent(db, venueId, row, fetchedAt, classification);
          if (inserted) summary.inserted++;
          else          summary.skipped++; // duplicate source_url
        } catch (rowErr) {
          summary.skipped++;
          summary.errors++;
          console.debug(`  [${label}] row skipped: ${rowErr.message}`);
        }
      }

      console.log(`[${label}] ✓ inserted=${summary.inserted} skipped=${summary.skipped}`
        + (audienceExcluded ? ` (of which ${audienceExcluded} excluded — kids/senior/family-only)` : '')
        + (canceledRemoved ? ` (${canceledRemoved} canceled/replaced events removed)` : ''));
      totals.inserted += summary.inserted;
      totals.skipped  += summary.skipped;
      totals.errors   += summary.errors;
      await logScrapeRunFinish(db, runId, {
        inserted: summary.inserted, skipped: summary.skipped, errorCount: summary.errors,
      });
    }
    } catch (err) {
      // Backstop: anything unexpected in one scraper skips that scraper,
      // never the rest of the run or the maintenance stages below.
      console.error(`[${scraper.name}] aborted: ${err.message}`);
      totals.errors++;
    }
  }

  // Belt-and-suspenders: the `purge-past-events` pg_cron job (see
  // offmap/supabase/migrations) already deletes events on an hourly
  // schedule regardless of whether scraping runs, but purge here too in
  // case pg_cron isn't enabled on this Supabase project.
  console.log('\n[runner] purging past events…');
  const purgedCount = await runStage('purgePastEvents', () => purgePastEvents(db));
  if (purgedCount != null) console.log(`[runner] purged ${purgedCount} past events`);

  // Defensive, same rationale as purgePastEvents above — pg_cron also runs
  // this hourly, but this covers Supabase projects where it isn't enabled.
  // Must run after purgePastEvents so a venue's last event has already been
  // deleted before checking whether it's now orphaned.
  console.log('[runner] purging orphaned temporary venues…');
  const orphanedCount = await runStage('purgeOrphanedTemporaryVenues', () => purgeOrphanedTemporaryVenues(db));
  if (orphanedCount != null) console.log(`[runner] purged ${orphanedCount} orphaned temporary venues`);

  // Community submissions (/suggest): check + draft new ones for
  // /admin/submissions, and register approved places' events pages as
  // candidate sources. Before geocoding so approved venues get the same
  // enrichment/dedupe/display pass as everything else. See db/submission-checks.js.
  if (!skipGeocode && process.env.MAPBOX_TOKEN) {
    console.log('\n[submissions] checking new community submissions…');
    const subs = await runStage('submission-checks', () => runSubmissionChecks(db));
    if (subs) console.log(`[submissions] ${subs.checked} checked, ${subs.failed} failed — review at /admin/submissions`);
  }
  const followUp = await runStage('submission-follow-up', () => followUpApprovedSubmissions(db));
  if (followUp?.followedUp) console.log(`[submissions] followed up ${followUp.followedUp} approved, ${followUp.sourcesAdded} candidate source(s)`);

  // Geocode any venues the scrapers didn't supply coords for
  if (!skipGeocode && process.env.MAPBOX_TOKEN) {
    console.log('\n[geocoder] geocoding new venues without coordinates…');
    const geo = await runStage('geocodePendingVenues', () => geocodePendingVenues());
    if (geo) console.log(`[geocoder] ${geo.resolved} resolved, ${geo.failed} failed`);

    console.log('\n[geocoder] backfilling neighborhoods for pre-geocoded venues…');
    const nb = await runStage('backfillNeighborhoods', () => backfillNeighborhoods());
    if (nb) console.log(`[geocoder] ${nb.resolved} neighborhoods resolved, ${nb.failed} failed`);

    console.log('\n[enrich] backfilling address details for geocoded venues…');
    const addrResult = await runStage('backfillAddressDetails', () => backfillAddressDetails());
    if (addrResult) console.log(`[enrich] ${addrResult.resolved} resolved, ${addrResult.failed} failed`);
  }

  // Outside the skipGeocode guard — this is pure website scraping, no
  // Mapbox call — so --skip-geocode runs (e.g. scrape:instagram) still get it.
  // Wrapped in runStage like every stage below, not left unguarded like
  // before: this one runs ahead of all of them, so letting it abort the run
  // meant a single failure here (e.g. one venue's DB update erroring mid-
  // pool) silently skipped duplicate-venue merging, completeness scoring,
  // and the can_display gate every time it happened — see
  // enrichVenuesFromWebsite's own doc comment in db/enrich-venues.js.
  //
  // Closure check first: it clears links to lapsed domains now serving spam,
  // which enrichment would otherwise scrape for a description and logo.
  // Capped per run; each venue is rechecked every 90 days. Only queues
  // review flags — see db/venue-closure.js and `npm run audit-venue-closures`.
  console.log('\n[closures] checking venue websites for closures…');
  const closureResult = await runStage('checkVenueClosures', () => checkVenueClosures(db, { limit: 150 }));
  if (closureResult) console.log(`[closures] checked ${closureResult.checked}, ${closureResult.newFlags} new review flag(s) — npm run audit-venue-closures -- --report`);

  console.log('\n[enrich] enriching venues from their websites…');
  const webResult = await runStage('enrichVenuesFromWebsite', () => enrichVenuesFromWebsite(db));
  if (webResult) console.log(`[enrich] ${webResult.enriched} enriched, ${webResult.skipped} skipped`);

  // Every stage below is wrapped with runStage: none of these are allowed
  // to abort the ones after it. Previously this whole tail ran unguarded,
  // so one stage timing out or hitting a network error (both have happened
  // in production — see runStage's doc comment) silently skipped
  // recomputeVenueCanDisplay entirely, which is the one function that
  // actually enforces the junk-venue display gate.
  console.log('\n[runner] recomputing venue completeness scores…');
  await runStage('recomputeVenueCompletenessScores', () => recomputeVenueCompletenessScores(db));

  // Must run before recomputeVenueCanDisplay just below, which reads
  // is_permanent — same pre/post-merge redundancy rationale as that call.
  console.log('[runner] recomputing venue permanence (pre-merge)…');
  const preMergePermanenceCount = await runStage('recomputeVenuePermanence (pre-merge)', () => recomputeVenuePermanence(db));
  if (preMergePermanenceCount != null) console.log(`[runner] ${preMergePermanenceCount} venue(s) promoted to permanent`);

  // Business type (restaurant/café/bar) of event-derived places, from Mapbox
  // Search Box — read by recompute_venue_host_only just below. 100 per run,
  // each rechecked every 180 days. See db/venue-poi-type.js.
  if (!skipGeocode) {
    console.log('[runner] checking business types of event-derived places…');
    const poiResult = await runStage('classifyVenuePoiTypes', () => classifyVenuePoiTypes(db, { limit: 100 }));
    if (poiResult) console.log(`[runner] checked ${poiResult.checked}, matched ${poiResult.matched}, ${poiResult.hostOnly} are restaurants/cafés/bars to show as event locations`);

    // Places with nothing but a name and a pin (OSM shops/galleries): fill
    // website/phone/hours from Mapbox, rename "Books"-style generic names,
    // hide non-places. 100 per run. See db/venue-bare-enrich.js.
    console.log('[runner] enriching bare places…');
    const bare = await runStage('enrichBareVenues', () => enrichBareVenues(db, { limit: 100, commit: true }));
    if (bare) console.log(`[runner] checked ${bare.length} bare place(s): ${bare.filter(r => r.how).length} matched, ${bare.filter(r => r.update.name).length} renamed, ${bare.filter(r => r.hide).length} hidden`);
  }

  // Categories from what kind of place a venue is (parks → Outdoors only,
  // nightclubs lose a one-off book club's Talks, antique shops called
  // "...Gallery" leave Visual Arts…). Strips what this run's events unioned
  // onto event-only venues. After the POI check, which some rules read.
  console.log('[runner] enforcing venue-kind categories…');
  const kindResult = await runStage('enforceVenueKindCategories', () => enforceVenueKindCategories(db));
  if (kindResult) console.log(`[runner] venue-kind categories changed on ${kindResult.changed} venue(s)`, kindResult.byRule);

  // Name-based "hosts events but isn't a place" flag — see recomputeVenueHostOnly.
  // Runs again after the merges below, since a merge can rename the winner.
  console.log('[runner] recomputing venue host-only flags (pre-merge)…');
  const preMergeHostOnly = await runStage('recomputeVenueHostOnly (pre-merge)', () => recomputeVenueHostOnly(db));
  if (preMergeHostOnly != null) console.log(`[runner] host-only flag changed on ${preMergeHostOnly} venue(s)`);

  // Run the display-gate recompute here too, BEFORE the merge/dedup block —
  // not just after. is_source_suspect (unlike the old category-shape check
  // it replaces) isn't defeated by the category-array unions merges
  // perform, so it's safe to apply early; this guarantees at least one
  // successful application of the gate even if mergeCrossNameDuplicateVenues
  // times out below, which has happened in production.
  console.log('[runner] recomputing venue can_display (pre-merge)…');
  const preMergeDisplayCount = await runStage('recomputeVenueCanDisplay (pre-merge)', () => recomputeVenueCanDisplay(db));
  if (preMergeDisplayCount != null) console.log(`[runner] can_display refreshed for ${preMergeDisplayCount} venues`);

  console.log('[runner] merging duplicate venues…');
  const venueMerge = await runStage('mergeDuplicateVenues', () => mergeDuplicateVenues(db));
  if (venueMerge) console.log(`[runner] merged ${venueMerge.mergedCount} venues across ${venueMerge.groupCount} duplicate groups`);

  console.log('[runner] merging cross-name duplicate venues…');
  const crossMerge = await runStage('mergeCrossNameDuplicateVenues', () => mergeCrossNameDuplicateVenues(db));
  if (crossMerge) console.log(`[runner] merged ${crossMerge.mergedCount} cross-name duplicates`);

  console.log('[runner] queuing low-confidence duplicate candidates…');
  const queuedCount = await runStage('queueLowConfidenceVenueDuplicates', () => queueLowConfidenceVenueDuplicates(db));
  if (queuedCount != null) console.log(`[runner] ${queuedCount} new candidate pair(s) queued for review`);

  console.log('[runner] recomputing venue completeness scores (post-merge)…');
  await runStage('recomputeVenueCompletenessScores (post-merge)', () => recomputeVenueCompletenessScores(db));

  // Run again post-merge: a merge can push a venue's lifetime_event_count
  // over the promotion threshold for the first time (merge_venue_into sums
  // the two sides' counts), and the pre-merge pass above wouldn't see that.
  console.log('[runner] recomputing venue permanence (post-merge)…');
  const postMergePermanenceCount = await runStage('recomputeVenuePermanence (post-merge)', () => recomputeVenuePermanence(db));
  if (postMergePermanenceCount != null) console.log(`[runner] ${postMergePermanenceCount} venue(s) promoted to permanent`);

  console.log('[runner] recomputing venue host-only flags (post-merge)…');
  const postMergeHostOnly = await runStage('recomputeVenueHostOnly (post-merge)', () => recomputeVenueHostOnly(db));
  if (postMergeHostOnly != null) console.log(`[runner] host-only flag changed on ${postMergeHostOnly} venue(s)`);

  console.log('[runner] recomputing venue can_display (post-merge)…');
  const venueDisplayCount = await runStage('recomputeVenueCanDisplay (post-merge)', () => recomputeVenueCanDisplay(db));
  if (venueDisplayCount != null) console.log(`[runner] can_display refreshed for ${venueDisplayCount} venues`);

  console.log('\n[runner] recomputing can_display…');
  const displayCount = await runStage('recomputeCanDisplay', () => recomputeCanDisplay(db));
  if (displayCount != null) console.log(`[runner] can_display refreshed for ${displayCount} events`);

  // After recomputeCanDisplay: the count only includes displayable events.
  console.log('[runner] refreshing venue live event counts…');
  const liveCountChanged = await runStage('refreshVenueLiveEventCounts', () => refreshVenueLiveEventCounts(db));
  if (liveCountChanged != null) console.log(`[runner] live_event_count changed on ${liveCountChanged} venue(s)`);

  console.log('[runner] recomputing duplicate groups…');
  const dupes = await runStage('recomputeDuplicateGroups', () => recomputeDuplicateGroups(db));
  if (dupes) console.log(`[runner] ${dupes.groupCount} duplicate groups (${dupes.eventCount} events) found`);

  console.log('[runner] recomputing completeness scores…');
  const scoredCount = await runStage('recomputeCompletenessScores', () => recomputeCompletenessScores(db));
  if (scoredCount != null) console.log(`[runner] completeness_score refreshed for ${scoredCount} events`);

  return totals;
}
