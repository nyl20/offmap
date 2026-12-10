# Google Places API: plan and backlog

**Status (2026-12-08): on hold — no `GOOGLE_PLACES_API_KEY` yet.** Nothing below is built except the website backfill in item 4, which already exists and skips itself without a key.

This is the running list of everything we want Google Places for. **When a new use comes up, add it to [Backlog](#backlog) with the date and why.** When the key arrives, work top to bottom.

## Before writing any code

1. **Get the key.** In a Google Cloud project, enable "Places API (New)" (not the legacy Places API), create an API key restricted to that API, and set a budget alert. Put the key in `data/ingestion/.env` as `GOOGLE_PLACES_API_KEY`.
2. **Read the current terms. This decides what we're allowed to build.** Google's Service Specific Terms for Places say (in the versions we found):
   - Places content must not be used together with a non-Google map. Our map is Mapbox.
   - Only the `place_id` may be stored indefinitely. Latitude/longitude may be cached for up to 30 days. Other content (names, hours, ratings, photos, status) generally can't be stored long-term.

   This is why the uses below avoid showing or storing Google data. Each one uses Google only as a check, and the fact we keep comes from our own decision or another source. Confirm on the live terms page that this reading still holds. The trickiest case is item 1 (storing "closed" because Google said so); see its note.
3. **Check prices on the live SKU page.** `businessStatus` is a Text Search **Pro** field. `websiteUri` is **Enterprise**. A request is billed at the highest tier of any field in its field mask, so combine fields deliberately. A request asking only for `places.id` is the cheapest tier ("Essentials IDs Only"). Since March 2025, each SKU has its own free monthly usage cap instead of the old $200 credit. Look up the current caps and prices before the first full sweep.

## Planned uses, in order

### 1. Closure detection (the reason we want the key)
- **What:** For each displayed place with no live events, ask Places for `businessStatus`.
  - `CLOSED_PERMANENTLY` closes the venue (`permanently_closed_at`, `closure_source = 'google_places'`).
  - `CLOSED_TEMPORARILY` queues a review flag.
  - `OPERATIONAL` resolves open `website_dead` / `website_mismatch` flags as "still open".
- **Why:** Website signals miss closed places whose site is still up or that never had a site. Technical Equipment Supply was found by a person, not a scraper.
- **Where:** extend `data/ingestion/db/venue-closure.js` (`checkVenueClosures`), which already chooses who's due (90-day recheck, live events skip) and records flags. New flag signal values need the `venue_closure_flags.signal` check constraint widened. The table is from `supabase/migrations/20261218000000_add_venue_closure.sql`.
- **Matching:** Text Search with `"<name>, <address>"` and a ~500 m location bias, like `db/backfill-google-places-website.js`. Then require `looksLikeSameVenue()` (in `scrapers/utils.js`) **and** distance under ~150 m before trusting the result. A wrong match would hide a real venue.
- **Terms note:** If storing a closure *because Google said so* counts as building a dataset from Google content, fall back to this: Google's answer only raises a high-priority review flag, a person confirms it, and the stored note cites the venue's own site or another public source.
- **Volume:** about 1,600 displayed places have no live events (Dec 2026). About 866 of those have websites. A full sweep is at most about 1,600 Pro calls, then far fewer each 90-day cycle if we keep `place_id`s (item 2).

### 2. Store `google_place_id` on venues
- **What:** Add a `venues.google_place_id` column. Fill it with an IDs-only Text Search (cheapest tier), with the same matching rules as item 1.
- **Why:** It's the one field the terms let us keep. Later refreshes then become Place Details calls by ID, with no re-matching or wrong matches. It's also a perfect duplicate key: two venue rows with the same `place_id` are the same place. Feed that into `mergeCrossNameDuplicateVenues` / `queueLowConfidenceVenueDuplicates` in `db/funnel.js`.
- **Note:** `place_id`s can change over time. Refresh any ID that Details reports as `NOT_FOUND`.

### 3. Work through the closure review queue first
- **What:** Before the full sweep, run item 1 on every open `venue_closure_flags` row (`npm run audit-venue-closures -- --report`). In Dec 2026 that's 28 `website_dead`, 7 `domain_hijacked` and about 13 `website_mismatch`.
- **Why:** It's a small, cheap batch, and it settles cases that website checks can't, e.g. whether Grey Art Gallery was renamed or closed, or whether Fortnight Institute still exists.

### 4. Correct websites (script exists)
- **What:** `npm run` the existing backfill. `pipelines/backfill-google-places-website.js` fills `website_url` for venues with no website and no image. It's Enterprise-tier because it asks for `websiteUri`.
- **Extend it to:** venues whose website was cleared as `domain_hijacked` / `domain_parked`, and `website_mismatch` venues. Those need the place's *current* site.
- **Cost tip:** If one call needs both `businessStatus` and `websiteUri`, you pay Enterprise once instead of Pro plus Enterprise. Combine items 1 and 4 for venues that need both.
- **Terms note:** A website URL we then fetch and verify ourselves is our own data. Double-check this still holds under the current terms.

### 5. Category check for generic OSM shops
- **What:** Compare Places `primaryType` / `types` (e.g. `book_store`, `art_gallery`, `jewelry_store` vs `dry_cleaner`) with our categories. Use it for the ~851-row "generic single-category OSM shop" review bucket (see `db/venue-quality.js`).
- **Use as:** evidence for a person or for `set-venue-category`, not stored as our category. Check which SKU `types` falls under.

### 6. Pin sanity check for untrusted locations
- **What:** For pins `fix-venue-locations` couldn't resolve (e.g. VCPA Learning Garden, Baisley Pond Park House), check whether Google's location is within ~100 m of ours.
- **Fix with:** Mapbox, not Google coordinates. Google lat/lng can only be cached for 30 days, and can't go on a Mapbox map anyway.

## Not allowed (don't build these)
- **Showing Google ratings, reviews, photos, opening hours or "open now" on venue pages.** This is the non-Google-map rule, plus attribution requirements. The README's "ratings from Google Places or Yelp" idea is blocked for Google; we have our own reviews (`20261201000000_add_reviews_and_photos.sql`).
- **Discovering new venues** with Nearby Search and saving Google's name/address/location as venue rows. That stores Places content. At most, use Google to find candidates, then build the row from OSM, the venue's own site, or Mapbox.

## Backlog
Add new ideas here: date, idea, why, and which numbered item it belongs to (if any).

- 2026-12-08: Run item 1 automatically when a user reports a venue closed (a "Report closed" button is proposed, not built yet).

## Decision log
- **2026-12-08:** Closure detection is built on website signals only, as review flags (`db/venue-closure.js`, `npm run audit-venue-closures`, `npm run set-venue-closed`). Google Places is on hold until the user gets a key; this doc tracks everything waiting on it.
