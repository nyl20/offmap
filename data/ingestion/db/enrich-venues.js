import { getDb } from './supabase.js';
import { enrichVenue } from '../scrapers/local-spots/enrichVenue.js';
import { isGenericOsmCraftShopVenue } from './purge-service-trade-venues.js';

// enrichVenue() (scrapers/local-spots/enrichVenue.js) scrapes JSON-LD/OG tags
// off any website — it's already source-agnostic, but until now was only
// ever invoked inline during local-spots.js's own scrape. This reuses it as
// a standalone maintenance pass against any venue with a website_url and
// gaps in description/phone/hours/image, regardless of which scraper (or the
// curated-landmark seed) produced the row.
//
// Bounded concurrency rather than local-spots.js's original one-at-a-time +
// 1500ms delay: that rate limit made sense there (one source, scraped as a
// batch off the back of a single feed), but here every row is a different
// venue's own distinct domain, so there's no shared host to be polite to —
// serial processing just means waiting out backlog size x per-request
// latency for no benefit. Verified live: with several hundred venues
// pending and the serial version, this stage alone could run 15-20+
// minutes, during which an interrupted/killed/timed-out process (confirmed
// happening in practice) skips every maintenance stage after it in
// runner.js (duplicate-venue merging, completeness scoring, the
// can_display gate) — a growing backlog made that risk worse over time, not
// better. A small fixed concurrency still caps how many requests are ever
// in flight at once (no burst against this process's own resources),
// without the serial wait being proportional to backlog size at all.
const CONCURRENCY = 8;

export async function enrichVenuesFromWebsite(db, { concurrency = CONCURRENCY } = {}) {
  const { data: candidates, error } = await db
    .from('venues')
    .select('id, name, website_url, description, phone, venue_opening_hours, image_url, geocode_provider, categories, sub_categories')
    .not('website_url', 'is', null)
    .or('description.is.null,phone.is.null,venue_opening_hours.is.null,image_url.is.null');
  if (error) throw new Error(`fetching enrichment-pending venues failed: ${error.message}`);

  // Skip presumptively-stale OSM craft/shop rows entirely — they can never
  // pass recompute_venue_can_display() (see migrations_archive/
  // 20260803000000_tighten_venue_can_display.sql) regardless of what this
  // scrapes, so enriching them is pure waste, and risks pulling untrusted
  // content from an arbitrary (sometimes compromised) third-party website
  // into the database for a row that will still never display.
  const skippedSuspect = candidates.filter(isGenericOsmCraftShopVenue).length;
  const pending = candidates.filter(v => !isGenericOsmCraftShopVenue(v));
  if (skippedSuspect > 0) {
    console.log(`[enrich] skipping ${skippedSuspect} presumptively-stale OSM craft/shop venue(s) — can never pass the display gate`);
  }

  const summary = { enriched: 0, skipped: 0 };

  // One venue's own failure — including enrichVenue() itself, which already
  // catches everything internally and returns an empty result, so the real
  // risk here is the DB update below — must never abort the other venues'
  // turn in the pool, let alone the whole pipeline run after this stage.
  // Previously an update error was thrown straight out of the loop, which
  // (since this call wasn't wrapped the way every later runner.js stage is
  // via runStage()) could take the rest of that night's run down with it.
  async function processVenue(venue) {
    const extra = await enrichVenue(venue.website_url, venue.name);

    const patch = {};
    if (!venue.description && extra.description) patch.description = extra.description;
    if (!venue.phone && extra.phone) patch.phone = extra.phone;
    if (!venue.venue_opening_hours && extra.opening_hours) patch.venue_opening_hours = extra.opening_hours;
    if (!venue.image_url && extra.image_url) patch.image_url = extra.image_url;

    if (!Object.keys(patch).length) {
      summary.skipped++;
      return;
    }

    const { error: updateError } = await db.from('venues').update(patch).eq('id', venue.id);
    if (updateError) {
      console.error(`[enrich] venue ${venue.id} "${venue.name}" update failed: ${updateError.message}`);
      summary.skipped++;
      return;
    }
    console.log(`[enrich] ✓ venue ${venue.id} "${venue.name}" → ${JSON.stringify(patch)}`);
    summary.enriched++;
  }

  let nextIndex = 0;
  async function worker() {
    while (nextIndex < pending.length) {
      const venue = pending[nextIndex++];
      try {
        await processVenue(venue);
      } catch (err) {
        console.error(`[enrich] venue ${venue.id} "${venue.name}" failed: ${err.message}`);
        summary.skipped++;
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, worker));

  if (pending.length === 0) console.log('[enrich] No venues need website enrichment.');

  return summary;
}
