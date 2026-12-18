# NYC Events Map

An interactive map of NYC events. A data pipeline collects and geocodes events from multiple sources, funnels them into Supabase (Postgres + PostGIS), and serves them to a Mapbox GL JS frontend. The same Supabase project is the planned backend for [`offmap`](offmap/), a future Expo mobile app — see `offmap/docs/plan.md`.

---

## How it works

```
Scrapers / CSV intake
        ↓
   Supabase (Postgres + PostGIS)  ←→  Mapbox Geocoding API
        ↓
   Express API  (/api/events → GeoJSON)
        ↓
   Mapbox GL JS map  (public/index.html)
```

1. **Collect** — run `npm run scrape` to pull events from web sources, or `npm run intake` to load a CSV manually.
2. **Geocode** — scrapers that supply coordinates (BBG) skip this step. Others are geocoded via Mapbox after each scrape.
3. **Review** — events from low-confidence sources land in `needs_review` status and don't appear on the map until approved via `POST /api/events/:id/status`.
4. **Serve** — `npm run serve` starts the Express server and map at `http://localhost:3000`.

The backend talks to Supabase over its HTTPS Data API (`@supabase/supabase-js`), not a raw Postgres connection — Supabase's direct-connection host is IPv6-only, which made it unreachable from some networks. Anything beyond a plain insert/update/select (COALESCE-based venue enrichment, PostGIS point construction, the set-based `can_display`/duplicate-group recompute) is implemented as a Postgres function (see `offmap/supabase/migrations_archive/` and `migrations/`) and called via `.rpc(...)`, restricted to `service_role` so the public anon key can't invoke them.

---

## Setup

1. Create a Supabase project, then in its **SQL Editor** run, in order:
   - `offmap/supabase/migrations_archive/20260621000000_init_schema.sql` — tables, indexes, RLS, `nearby_events`
   - `offmap/supabase/migrations_archive/20260621000001_funnel_functions.sql` — the RPCs the backend writes through
   - every other file in `offmap/supabase/migrations_archive/`, then any in `offmap/supabase/migrations/`, in filename (date) order — includes `20260828000000_add_event_sources.sql`, required before `npm run onboard-source` or `npm run scrape:genericurl` will work
2. Copy `.env` and fill in your tokens (see [Environment variables](#environment-variables)), including `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` from Project Settings → API.
3. `npm install`
4. (Optional) `npm run migrate-sqlite` — one-time backfill if you have an existing `data/events.db` from before this moved to Supabase.
5. `npm run scrape` — populates the database.
6. `npm run serve` — opens the map.

---

## npm scripts

| Script | What it does |
|---|---|
| `npm run migrate-sqlite` | One-time backfill of a legacy `data/events.db` into Supabase, through the same upsert/insert RPCs the scrapers use |
| `npm run intake <file.csv>` | Loads a CSV file of events into the database |
| `npm run geocode-pending` | Geocodes any venues that are missing coordinates |
| `npm run scrape` | Runs all scrapers (including Instagram and genericurl), then geocodes new venues |
| `npm run scrape:instagram` | Runs only the Instagram scraper, skipping geocoding and global recomputes — faster for testing |
| `npm run scrape:genericurl` | Runs only the generic-URL source scraper, skipping geocoding — faster for testing |
| `npm run seed-art-sources` | Dry-runs (or with `--commit`, inserts as `active`) the curated museum/gallery sources in `config/art-sources.json` — see [Exhibitions](#exhibitions-museums-and-galleries) |
| `npm run discover-art-sources` | Finds and test-extracts exhibitions/events pages on Visual Arts & Museums venues' websites; `--commit` saves passing ones as `candidate` |
| `npm run seed-bookstore-sources` | Same as `seed-art-sources`, for the curated bookstore events pages in `config/bookstore-sources.json` — see [Bookstores](#bookstores) |
| `npm run discover-bookstore-sources` | Same as `discover-art-sources`, over bookstore venues (`sub_categories` contains `Books`) |
| `npm run fix-venue-locations` | Dry-runs (or with `--commit --from-report=<report>`, applies) fixes for wrong pins and wrong/vague address text — rounded or shared pins, centroid pins found by name, missing street numbers, wrong city/ZIP/state. See [Venue locations](#venue-locations) |
| `npm run audit-venue-closures` | Checks websites of displayed places with no live events (each every 90 days) for closing notices, dead or hijacked domains, and lists open closure flags (`-- --report` lists only). See [Closed venues](#closed-venues) |
| `npm run set-venue-closed` | `-- --ids 1,2 --close --note "…"` hides venues as permanently closed; `--open` clears their flags; `--reopen` undoes a close |
| `npm run onboard-source <url>` | Checks a brand-new candidate URL once and, if it clears the quality bar, saves it into `event_sources` as `candidate` for later review/promotion — see [Generic-URL event sources](#generic-url-event-sources) |
| `npm run serve` | Starts the web server at `http://localhost:3000` |

Pass `--skip-geocode` to any scrape command to skip the Mapbox geocoding and recompute passes: `node scripts/scrape.js luma --skip-geocode`.

### Scheduled runs

The `com.mapapp.scrape` LaunchAgent fires `scripts/run-daily-scrape.sh` at 4pm local time every day (or on the next wake, if the Mac is asleep then — `caffeinate -i` can't keep a lid-closed MacBook awake, which is why it no longer runs at 4am), but not every scraper runs every day. The script picks tiers by date (tier lists and the data behind them are in the script's header):

| Tier | Scrapers | When |
|---|---|---|
| daily | reddit, timeout, untappedcities, luma, eventbrite, residentadvisor, genericurl | every run |
| every3 | nycparks, galleriesnow, dia, umma, icp, bureau, easternmarket | every 3rd day (days since the Unix epoch divisible by 3) |
| weekly | local-spots, osm_museums | Sundays |

Each run is two `npm run scrape -- <names>` passes, the daily tier first, so fresh events get geocoded and displayable even if a multi-hour heavy crawl stalls. Unscheduled scrapers (zero-yield as of 2026-12: dice, thrillist, met, brooklynmuseum, donyc, moma, bbg, theskint) stay in `SCRAPERS` and can still be run by hand. `DRY_RUN=1 bash scripts/run-daily-scrape.sh` prints what today's run would do; `SCRAPE_TIERS="daily every3 weekly"` overrides the date-based choice.

---

## Environment variables (`.env`)

| Variable | Required | Description |
|---|---|---|
| `MAPBOX_TOKEN` | Yes | Public token from mapbox.com — used for the map and geocoding API |
| `SUPABASE_URL` | Yes | Project URL, e.g. `https://<ref>.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | From Project Settings → API. Bypasses RLS — server-side only (runner.js/server.js/geocoding/intake), never shipped to a client bundle |
| `SUPABASE_ANON_KEY` | No | Publishable key — only needed if a script reads through RLS as a public client would |
| `DB_PATH` | No | Path to a legacy SQLite file, only used by `npm run migrate-sqlite` (default: `./data/events.db`) |
| `REDDIT_CLIENT_ID` | No | Enables Reddit scraper — create a free "script" app at reddit.com/prefs/apps |
| `REDDIT_CLIENT_SECRET` | No | Paired with `REDDIT_CLIENT_ID` |
| `EVENTBRITE_TOKEN` | No | Reserved for future use — Eventbrite's search API is currently deprecated; the scraper uses HTML scraping instead (no token required) |
| `APIFY_TOKEN` | No | Apify token (apify.com → Settings → Integrations) — runs the `apify/instagram-post-scraper` actor to fetch posts, enables `instagram.js` |
| `GROQ_API_KEY` | No | Groq API key (free tier, no card required) — used by the Instagram scraper for event parsing from captions. Get one at console.groq.com → API Keys |
| `GEMINI_API_KEY` | No | Google Gemini API key (free tier) — used by the generic-URL scraper's text extraction fallback tiers, and by the (paused) Instagram scraper's flyer OCR (`ocrFlyer.js`). Get one at aistudio.google.com |
| `OVERPASS_URLS` | No | Comma-separated Overpass endpoints for `local-spots`/`osm_museums`, tried in order. Default: maps.mail.ru, overpass.osm.ch, then overpass-api.de (which banned this machine's IP in 2026-12) — see `scrapers/lib/overpass.js` |
| `GOOGLE_PLACES_API_KEY` | No | Places API (New) key. Not set yet; enables `backfill-google-places-website.js` today and the closure/verification work planned in [`docs/google-places-plan.md`](../../docs/google-places-plan.md) |
| `PORT` | No | Server port (default: `3000`) |

**Mapbox free tier:** geocoding is billed per venue address, not per scrape run. Each address is geocoded once and stored permanently. The map itself counts one load per user session.

**Groq free tier:** 30 requests/min, 14,400 requests/day on `llama-3.3-70b-versatile` — one call per Instagram post, comfortably covers 30+ accounts at ~10 posts/account.

**Gemini free tier:** 1,500 requests/day on `gemini-flash-latest` — used only by the generic-URL scraper's LLM fallback tiers.

---

## Database (Supabase)

Schema lives in `offmap/supabase/migrations_archive/` (applied) and `migrations/` (new), not in this app — it's shared with the future `offmap` mobile app. Highlights vs. the old SQLite schema:

- `venues.location` is a `geography(point, 4326)` (PostGIS) instead of bare `latitude`/`longitude` columns. `latitude`/`longitude` still exist as generated columns (`ST_Y`/`ST_X`) so existing query code didn't need to change.
- `events.tags` is a native `text[]` instead of JSON-encoded text.
- `events.search_text` (computed in JS, same as before) backs a generated `tsvector` column (`search_vector`, GIN-indexed) for real full-text search.
- `scrape_runs` logs one row per scraper per `npm run scrape` invocation (`source_name`, counts, errors) — funnel observability that didn't exist in the SQLite version.
- `saved_events`/`profiles` and a `nearby_events(lat, lng, radius_meters)` RPC exist for the future mobile app (per `offmap/docs/plan.md`), not used by this Express app.
- RLS: public (anon) reads are limited to `venues` and to `events` where `can_display = true`. This Express backend uses `service_role`, which bypasses RLS entirely.

---

## File reference

### `db/`

| File | Purpose |
|---|---|
| `supabase.js` | `getDb()` returns a singleton `@supabase/supabase-js` client authenticated with `SUPABASE_SERVICE_ROLE_KEY` — server-side only |
| `funnel.js` | Shared upsert logic used by both `runner.js` and `csv-intake.js`: `classifyRow` (runs `classify()` once per row so callers can pass the same result into both of the below instead of classifying twice), `upsertVenue`/`insertEvent` (call the `upsert_venue`/`insert_event` RPCs — see [Database](#database-supabase)), `recomputeCanDisplay`/`recomputeDuplicateGroups`/`recomputeCompletenessScores`/`recomputeVenueCompletenessScores`/`mergeDuplicateVenues`/`purgePastEvents` (call their respective RPCs) |
| `eventSources.js` | CRUD + health-tracking for `event_sources`, used exclusively by `scrapers/genericurl/` and `pipelines/onboard-source.js` — not part of the shared venue/event upsert path. Plain `.from('event_sources')` calls for reads/writes; `recomputeSourceHealth()` calls the `recompute_source_health` RPC. |

### `intake/`

| File | Purpose |
|---|---|
| `csv-intake.js` | Parses a CSV file, validates required fields, then runs each row through the same `upsertVenue`/`insertEvent` as the scrapers (address splitting, `normalized_title`/`search_text`, etc.). Duplicate `source_url` values are silently skipped. |

### `geocoding/`

| File | Purpose |
|---|---|
| `mapbox.js` | Geocodes venues via the Mapbox Geocoding API. Uses `venue name + address` when the address is generic ("New York, NY"). Skips placeholder "New York City" venues. Caches results per geocode query within a run so venues sharing an address (e.g. several spaces in the same building) only cost one Mapbox call. Stores results permanently (via the `set_venue_geocode` RPC, which builds the PostGIS point) so each address is only ever billed once. Also exports `backfillNeighborhoods()` — a reverse-geocode pass that fills in `neighborhood` for venues that already have coordinates from their own scraper (and therefore never went through forward geocoding) — this one's a plain column update, no RPC needed. |

### `api/`

| File | Purpose |
|---|---|
| `server.js` | Express server. Serves `public/index.html` with the Mapbox token injected. Three endpoints: `GET /api/events` (GeoJSON, filtered to NYC bounds, includes `source_name` for panel attribution), `GET /api/categories` (5-minute in-memory cache), `POST /api/events/:id/status` (approve/reject; fires `recompute_can_display` in the background instead of making the caller wait on a full-table pass). |

### `scrapers/`

| File | Purpose |
|---|---|
| `utils.js` | Shared helpers — date/time extraction from free text, price/free detection, text normalization (`normalizeText`, `buildSearchText`), `extractAgeRestriction`, `splitUSAddress` (handles commas, semicolons, trailing "USA"/"United States", and city+state+zip merged into one segment), `buildWeeklyRRule` |
| `runner.js` | Orchestrates all scrapers: logs a `scrape_runs` row per source, inserts rows into Supabase, purges past events, geocodes new venues, then recomputes venue completeness scores, merges duplicate venues, and recomputes `can_display` (from current venue/review state), duplicate groups (exact-match on `normalized_title` + calendar date), and completeness scores via RPC. There's no more `backfillDerivedFields` pass — every insert now goes through `upsertVenue`/`insertEvent`, which always compute these fields, so there are no legacy NULL gaps to backfill on a fresh Postgres table. A scraper that exports `venueOnly = true` + `fetchVenues()` (currently `museums.js` and `local-spots.js`) is routed through `upsertVenue()` alone, skipping `insertEvent()` entirely — for sources that supply permanent venues with no time-bound event to attach. |
| `bbg.js` | Brooklyn Botanic Garden events calendar. Static HTML (`li.dontmiss-event`), no key needed. `candidate` status. Supplies `external_id` (URL slug), `organizer_name` (= venue, BBG runs its own events), `recurrence_rule` for "Wednesdays & Fridays"-style listings. |
| `moma.js` | MoMA calendar. Tries JSON-LD then HTML. Currently Cloudflare-blocked; returns 0 with a warning. |
| `reddit.js` | `r/nycevents` via Reddit OAuth. Regex-extracts dates/venues/age restrictions from post titles. Requires `REDDIT_CLIENT_ID` + `REDDIT_CLIENT_SECRET`. `needs_review`. Supplies `external_id` (Reddit post id). |
| `timeout.js` | TimeOut NYC "things to do this week" article. Tiles parsed with approximate current-week dates. `needs_review`. Supplies `external_id` (article slug). |
| `theskint.js` | The Skint RSS feed (`theskint.com/rss`). Each item = one NYC event digest post. `needs_review`. Supplies `external_id` (post slug), best-effort `age_restriction`. |
| `untappedcities.js` | Untapped Cities tag page (Ghost CMS). Article cards with publish dates. `needs_review`. Supplies `external_id` (article slug). |
| `luma.js` | Luma NYC + Detroit via Luma's public discover API (`api.lu.ma/discover/get-paginated-events`, up to 6×50 events per market) — events with lat/lng, `city`/`region`/`country` from `geo_address_info`, and `external_id` (`api_id`). One `api.lu.ma/event/get` call per event supplies Luma's own categories (→ `tags`, plus direct/fallback `category_hints` — see the maps in the file) and the real event description. `candidate`. |
| `partiful.js` | **Paused (2026-12-01), not registered in `runner.js`** — Partiful stopped exposing per-event tags, so its events can't be categorized reliably (see the comment above `SCRAPERS` in `runner.js`). Partiful NYC explore page `__NEXT_DATA__`. `needs_review`. Supplies `external_id` (event id). |
| `eventbrite.js` | Scrapes Eventbrite's NYC + Detroit discover pages (9 pages — general, free, music, food, arts, nightlife, plus `arts--classes`/`hobbies--classes`/`hobbies--events`, where craft events actually surface). No key needed — reads JSON-LD from `window.__SERVER_DATA__`. Full address parts (`street`/`city`/`region`/`zip`) and `external_id` (numeric event id from URL) included. `candidate`. JSON-LD has no category or price, so each discover page's ids are batch-looked-up in Eventbrite's `api/v3/destination/events/` endpoint for EventbriteCategory/SubCategory/Format (→ `tags` + direct/fallback `category_hints`; the Format label is used structurally, never as a tag — see `mapEventbriteTaxonomy`), `is_free`, and min–max `price_text`. `organizer_name` is still absent. |
| `dice.js` | **Stub** — Dice.fm `/browse` geo-locks to user's IP city; no stable NYC URL found. See file for notes. |
| `thrillist.js` | **Stub** — Thrillist NYC URL structure changed (old paths 404). See file for notes. |
| `donyc.js` | Do NYC (`donyc.com/events`). Full Schema.org microformat with embedded lat/lng, address parts, and `external_id` (URL date+slug). `candidate`. |
| `nycparks.js` | NYC Parks events calendar (`nycgovparks.org/events`). Static HTML with Schema.org Event microdata, paginated up to 20 pages. `candidate`. Overlaps with `nycopendata.js` (same city agency, different feed) — relies on `recompute_duplicate_groups()` + the API's duplicate-group filtering to avoid showing the same event twice. |
| `residentadvisor.js` | Resident Advisor GraphQL API (area ID 8 = NYC). ~250 events/run with venue lat/lng, artist tags, `external_id` (RA event id), `age_restriction` (their `minimumAge` field — RA's electronic shows are almost always 21+), and `organizer_name` (first promoter). `candidate`. |
| `nycopendata.js` | **Paused (2026-12-15), not registered in `runner.js`** — it's the city's permit feed (field bookings, lawn closures, crew work) with no usable category, so junk like "High School Track Team Practice" landed in Community & Culture. NYC Open Data Socrata API (dataset tvpp-9vvx). Filters to public-interest event types: Special Events, Farmers Markets, Block Parties, Parades, etc. Excludes sports permits. `candidate`. Supplies `external_id` (`event_id`) and `organizer_name` (the issuing city agency). |
| `brooklynmuseum.js` | **Stub** — Vercel-blocked; needs API key from brooklynmuseum.org/opencollection/api. See file for notes. |
| `met.js` | **Stub** — Vercel-blocked; no events-specific API. See file for notes. |
| `museums.js` | NYC museums & art galleries as permanent **venues**, not events — OpenStreetMap Overpass API (`tourism=museum`/`tourism=gallery` within the NYC bbox), no key needed. Exports `fetchVenues()` + `venueOnly = true` instead of `fetchEvents()`; `runner.js` routes these through `upsertVenue()` only (never `insertEvent()`). Supplies coordinates directly (skips Mapbox forward geocoding) and the raw OSM `opening_hours` string into `venue_opening_hours`. Writes OSM's `addr:suburb`/`is_in:neighbourhood` into `neighborhood` directly when present; venues OSM didn't tag with one fall through to the regular `backfillNeighborhoods()` reverse-geocode pass. Source name logged as `osm_museums`. |
| `instagram.js` | **Paused** — built and functional (Apify fetches posts, `extractFlyerText` OCRs the post's flyer image via Gemini, `parseEvents` extracts structured events via Groq's free tier from the combined caption + flyer text) but not currently registered in `pipelines/runner.js`'s `SCRAPERS` array, so it doesn't run under `npm run scrape` or `npm run scrape:instagram`. Instagram public accounts listed in `config/instagram_accounts.json`. Calls `fetchApifyPosts` (runs the `apify/instagram-post-scraper` Apify actor) to fetch new posts, `extractFlyerText` per post to transcribe any event-relevant text baked into the post's cover image (non-fatal if it fails), then `parseEvents` (Groq structured extraction on caption + flyer text, one post can yield several events e.g. a roundup) per post. Requires `APIFY_TOKEN`, `GROQ_API_KEY`, and `GEMINI_API_KEY`. All events would land with `needs_review` status — nothing displays until approved. Source name: `instagram/@username`. To resume: add `GROQ_API_KEY` to `.env`, re-add `instagram` to the `SCRAPERS` array in `pipelines/runner.js`. |
| `icp.js` | International Center of Photography (`icp.org/events`). Static HTML (Drupal Views), no JSON-LD — deliberately not routed through `genericurl`, which would otherwise fall to an LLM call on every run for a page whose markup is actually stable; see the file's own header comment. `candidate`. |
| `galleriesnow.js` | GalleriesNow's NYC listing (`galleriesnow.net/new-york/`) — ~60 current gallery exhibitions in one static page, stored as `event_kind = 'exhibition'` and matched to existing gallery venues by address + name (`lib/venueResolve.js`). Skips itself until the exhibitions migration is applied. `candidate`. |
| `bureau.js` | Bureau gallery (`bureau-inc.com`). Reads Gatsby's own `/page-data/*.json` endpoints directly — the exact data that rendered the page — instead of scraping rendered HTML or guessing via `genericurl`'s LLM tiers; see the file's own header comment. `candidate`. |
| `easternmarket.js` | Eastern Market (`easternmarket.org/events/`), Metro Detroit. Hits the site's own "The Events Calendar" (Tribe) JSON REST API via the shared `scrapers/lib/tribeEvents.js` helper instead of scraping HTML. Excludes the feed's ~230 "Mobile Markets" fresh-truck-stop listings by category (a product decision, not a data-quality one — an *exclusion* on the "mobile-markets" slug rather than an inclusion of "events", since some genuine on-site programming carries no category at all; see the file's own header comment). `candidate`. |
| `dia.js` | Detroit Institute of Arts (`dia.org/events`), Metro Detroit. The site sits behind a Cloudflare managed challenge that blocks every plain HTTP request — fetched via the shared `scrapers/lib/fetchViaApify.js` helper instead, then parsed with cheerio against the real rendered Drupal markup (no JSON-LD present). Fetches one cumulative paginated view (`?page=8`) in a single Apify call rather than looping, de-duplicating each multi-day event's repeated DOM node by its per-occurrence `?event_date=` link. `candidate`. |
| `umma.js` | University of Michigan Museum of Art (`umma.umich.edu/visit/events/`), Metro Detroit. Same Cloudflare wall as `dia.js`, same `fetchViaApify.js` fetch path; this page is a short fixed "upcoming highlights" list with no pagination, unlike `dia.js`. `candidate`. |
| `genericurl/` | Arbitrary venue-website URLs registered in the `event_sources` table (see [Generic-URL event sources](#generic-url-event-sources) below) — not a fixed feed like every other scraper here. Detects whether a page publishes events and extracts them at the cheapest tier that works: schema.org JSON-LD/microdata, a platform adapter (Luma/Eventbrite/Partiful/Webflow), a generic embedded-JSON-state scan, then (only on a concrete validation failure) a small Gemini call on trimmed page text, escalating to a larger-context Gemini call as a last resort. Bot-walled/JS-only pages render through Apify (`render_mode = 'headless'`, re-rendered ~weekly). `content_kind = 'exhibitions'` sources use an exhibition-specific extraction — see [Exhibitions](#exhibitions-museums-and-galleries). Run alone with `npm run scrape:genericurl`. |
| `lib/tribeEvents.js` | Shared fetch/pagination helper for any site running WordPress's "The Events Calendar" (Tribe) plugin — a common plugin, so likely to recur on future one-off links. Used by `easternmarket.js`. |
| `lib/fetchViaApify.js` | Shared renderer for one-off sources blocked by bot-protection (Cloudflare managed challenges, etc.) that plain fetch can never reach. Reuses the `apify-client` dependency already integrated for Instagram scraping, calling the general-purpose `apify/website-content-crawler` actor instead of the Instagram-specific one. Used by `dia.js`/`umma.js` — would also be the fix for the `moma.js`/`met.js`/`brooklynmuseum.js` stubs above, if someone wants to re-enable those. |

### `scrapers/instagram/`

**Paused along with `instagram.js` above** — not part of the active pipeline. The extraction layer used exclusively by `instagram.js`. Requires a Groq API key (free tier), a Gemini API key (free tier), and an Apify token.

| File | Purpose |
|---|---|
| `fetchApify.js` | Runs the `apify/instagram-post-scraper` actor (via `apify-client`) for every account in `config/instagram_accounts.json` and returns posts normalized to `{ shortcode, username, caption, timestamp, media_type, media_urls, post_url, imageUrl }`. `imageUrl` is the post's static cover/thumbnail image — always present, unlike `media_urls`, which prefers the raw (non-OCR-able) `.mp4` for video/Reel posts. Media URLs are read directly from the Apify response (CDN links) — nothing is downloaded to disk. |
| `ocrFlyer.js` | Fetches a post's `imageUrl` and sends it to Gemini (`gemini-3.5-flash-lite`, pinned per explicit instruction — not the `-latest` alias pattern used in `genericurl/`) to transcribe any event-relevant on-screen text (title, date, time, venue, price) — catches details baked into a flyer graphic that never appear in the caption itself. Plain-text output, fed into `parseEvent.js` alongside the caption. Non-fatal: returns `null` on any fetch or API failure. Exports `extractFlyerText`. |
| `parseEvent.js` | Sends caption text (and, when available, OCR'd flyer text from `ocrFlyer.js`) to Groq (`llama-3.3-70b-versatile`) with a structured prompt and JSON schema (strict structured outputs). Resolves relative dates against the post's timestamp, filters categories to the controlled vocab, and returns an array of structured event objects (empty if the post describes no upcoming events — a post can also describe several, e.g. a roundup). Exports `parseEvents`. |

### `scrapers/genericurl/`

The detect/extract pipeline used exclusively by `genericurl.js` (technically `genericurl/index.js`) against sources in the `event_sources` table.

| File | Purpose |
|---|---|
| `index.js` | The scraper entry point (`name`/`envKey`/`fetchEvents()`). Reads `active`/`quiet` sources, runs `pipeline.processSource()` per one with a shared per-run LLM call budget (`GENERICURL_MAX_LLM_CALLS_PER_RUN`, default 100), records health via `db/eventSources.js`, then calls `recompute_source_health()` once. |
| `pipeline.js` | Orchestrates one source: cache/diff short-circuit → `detectSignals.js` → deterministic/adapter extraction → render-escalation check → LLM tiers (budget permitting) → `validate.js`. Every exit path returns a `status` + reason code; nothing is ever fabricated. |
| `fetchRaw.js` | Plain HTTP `fetchHtml()`/`fetchJson()` — the cheapest stage, tried first everywhere. |
| `detectSignals.js` | The ordered, short-circuiting detection chain: JSON-LD → "Add to calendar" links → known-platform match → generic embedded-state (`__NEXT_DATA__`/`__NUXT__`/etc.) → keyword+date-density heuristic → no signal. |
| `renderDecision.js` | Decides whether a plain-fetch result shows a genuine empty-shell SPA signature. `renderHeadless()` currently throws (`render_unsupported`) — Playwright is deliberately not added yet, see the file's own comments. |
| `validate.js` | Confidence scoring + required-field/date-plausibility checks, applied identically to every extraction tier. The single "stop or escalate" gate. |
| `contentHash.js` | Hashing helpers for the cache/diff gate — stripped text, shadow-API JSON body, or a bundle-fingerprint proxy. |
| `adapters/luma.js`, `eventbrite.js`, `partiful.js`, `elfsight.js`, `tribe.js`, `googleCalendar.js`, `webflow.js` | Platform adapters (`tribe.js` = WordPress The Events Calendar REST API, via `scrapers/lib/tribeEvents.js`; `googleCalendar.js` = a page's embedded public Google Calendar, read from its public iCal feed with recurring events expanded by `scrapers/lib/ics.js`; `eventbrite.js` also reads organizer pages), highest confidence/lowest marginal cost when they match. Luma's calendar-page path calls Luma's own public `api.lu.ma/calendar/get-items` shadow API rather than needing headless rendering. |
| `extract/deterministic.js` | Tier-1 JSON-LD/microdata scan, adapter-agnostic. |
| `extract/calendarLinks.js` | Tier-1 scan of Google Calendar template / Outlook compose links ("Add to calendar") — exact title, start/end and location per event. |
| `llmRowGuards.js` | Drops LLM rows whose printed weekday contradicts the resolved date, virtual-only events, closures and sales; sends pre-08:00 times to review. |
| `extract/trimText.js` | HTML → trimmed visible text for the LLM tiers, prioritizing text around date-like substrings over a naive head-of-document cutoff. |
| `extract/llmSmall.js` | Tier 2 — `gemini-flash-lite-latest` on a ~6K-char snippet. |
| `extract/llmLarge.js` | Tier 3, last resort — `gemini-flash-latest` on a ~20K-char snippet. Same vendor/family as tier 2, just more context. |

### `config/`

| File | Purpose |
|---|---|
| `instagram_accounts.json` | List of Instagram usernames to scrape. Edit this file to add or remove accounts — no code changes needed. |

### `pipelines/`

| File | Purpose |
|---|---|
| `migrate-sqlite-to-supabase.js` | CLI entry point for `npm run migrate-sqlite` — one-time backfill, not part of the regular pipeline |
| `intake.js` | CLI entry point for `npm run intake <file.csv>` |
| `geocode-pending.js` | CLI entry point for `npm run geocode-pending` |
| `backfill-categories.js` | CLI entry point for `npm run backfill-categories` |
| `scrape.js` | CLI entry point for `npm run scrape`. Pass scraper names to run a subset (e.g. `node pipelines/scrape.js luma instagram`). Pass `--skip-geocode` to skip the Mapbox geocoding and recompute passes. |
| `seed-sources.js` | `npm run seed-art-sources` / `seed-bookstore-sources` — dry-runs a curated `config/*-sources.json` list and, with `--commit`, inserts passing sources as `active`. |
| `discover-sources.js` | `npm run discover-art-sources` / `discover-bookstore-sources` — finds listing pages on venues' own websites per `--profile`, saves passing ones as `candidate`. |
| `fix-venue-locations.js` | `npm run fix-venue-locations` — venue pin/address audit and fix (see [Venue locations](#venue-locations)). |
| `onboard-source.js` | CLI entry point for `npm run onboard-source <url>` — checks a brand-new URL once and saves it into `event_sources` (as `candidate`) if it clears a quality bar. See [Generic-URL event sources](#generic-url-event-sources). |
| `serve.js` | CLI entry point for `npm run serve` |

### `public/`

| File | Purpose |
|---|---|
| `index.html` | Single-page Mapbox GL JS map. Centered on NYC. Clusters events at low zoom. Filter bar: category, date range, free-only. The Mapbox token is injected by the server at request time. Clicking a pin opens a slide-in event detail panel (see below) instead of the native Mapbox popup; hovering shows a lightweight title-only tooltip. |

**Event detail panel** — opens on marker click, slides in from the right (desktop) or up as a bottom sheet (mobile, ≤600px):
- **Hero image** with category-colored gradient placeholder when no `image_url` exists (no broken-image states)
- **Price badge** — Free / `$15–$30` / `From $20` / Price Unknown, parsed from `price_text` + `is_free`
- **Location row** (collapsed: neighborhood/venue name) → expands to show full address, Google Maps / Apple Maps links, and a Copy Address button with toast confirmation
- **Time row** (collapsed: short date + status badge — Upcoming / Happening Now / Ended) → expands to full date range with timezone
- **Description** — HTML-stripped, truncated to ~150 chars with "Show more"
- **Ratings section** — implemented but hidden; no scraper currently populates `rating`/`review_count` (see Data model notes below)
- Closes via ✕ button, Escape key, or backdrop click (mobile only)
- `window.map` is exposed globally for console debugging

### `data/`

| File | Purpose |
|---|---|
| `sample-events.csv` | 10 sample NYC events used for testing the pipeline end-to-end |
| `events.db` | SQLite database (git-ignored) |
| `instagram_state.json` | Auto-created on first successful Instagram scrape. Stores the most recent post shortcode and run timestamp per account so subsequent runs only fetch new posts. Git-ignored. |

---

## Review workflow

Events arrive with one of these statuses:

| Status | Meaning | Shows on map? |
|---|---|---|
| `candidate` | High-confidence source (BBG, manual CSV) | Yes (in dev mode) |
| `needs_review` | Low-confidence source (Reddit, TimeOut) | No — requires approval |
| `approved` | Manually approved | Yes (production) |
| `rejected` | Discarded | No |

Approve or reject an event:
```
POST /api/events/42/status   { "status": "approved" }
```

---

## Generic-URL event sources

Every other scraper in this pipeline targets one fixed, hand-written feed. `scrapers/genericurl/` is different: it's a registry of arbitrary venue-website URLs (a small gallery's Webflow site, an individual host's Luma calendar, an Eventbrite organizer page) tracked in the `event_sources` table, checked automatically as part of `npm run scrape`, and monitored for staleness/breakage over time.

**Onboarding a new URL:**
```
npm run onboard-source https://example.com/events
```
Runs the same detect → extract → validate pipeline once, prints what it found, and — only if it finds at least one valid event at average confidence ≥0.6 — saves the URL into `event_sources` with `status = 'candidate'`. Nothing is added automatically to the recurring schedule; a candidate sits idle until a human reviews it.

**Promoting a candidate:** open `supabase/reviews/event_sources_review.sql` in the Supabase SQL Editor, check the `candidate` rows, and flip one to `status = 'active'` once you're satisfied with what it found. From then on `npm run scrape` (and `npm run scrape:genericurl`) checks it every run.

**Health states** (`event_sources.status`):

| Status | Meaning | Checked by the scraper? |
|---|---|---|
| `candidate` | Onboarded, awaiting manual promotion | No |
| `active` | Confirmed good, checked every run | Yes |
| `quiet` | No new/future event seen in 45+ days — automatic, reversible the moment it lists something new again | Yes |
| `broken` | 5 consecutive hard failures (blocked/not found/no signal/extraction failed) — automatic | No |
| `disabled` | Confirmed dead — manual only, via the review SQL file | No |

Automatic transitions only ever move a source toward `quiet`/`broken`, never toward `disabled` and never `candidate → active` — matching the manual-confirmation pattern this schema already uses for venue-duplicate merges. See `supabase/reviews/event_sources_review.sql` for the full manual workflow (checking what's pending, disabling a confirmed-dead source, resetting a `broken` source after a transient outage).

**Cost tiers, cheapest first:** schema.org JSON-LD/microdata → "Add to calendar" links (Google Calendar template / Outlook compose links, `genericurl/extract/calendarLinks.js`) → a platform adapter (Luma/Eventbrite/Partiful/Elfsight/WordPress The Events Calendar/Webflow) → a generic scan of framework-embedded JSON (`__NEXT_DATA__` and similar) → a small Gemini call (`gemini-flash-lite-latest`) on trimmed page text → a larger-context Gemini call (`gemini-flash-latest`) as a last resort. Each tier only runs when the previous one failed a concrete validation check (unparseable date, missing location, or a mismatch between rows found and date-like text visible on the page) — most JSON-LD/adapter-covered sites never reach an LLM call at all. Headless rendering goes through Apify (`scrapers/lib/fetchViaApify.js`, needs `APIFY_TOKEN`), never a local browser: sources stored with `render_mode = 'headless'` (bot-walled sites) render up front, and a plain-HTTP source whose page turns out to be an empty JS shell escalates once and is flipped to `headless`. Headless sources re-render at most every `min_recheck_hours` (default 168 — about weekly), since each render is billed.

**LLM rows are checked before scoring** (`genericurl/llmRowGuards.js`): the model is told today's date (so year-less dates like "Tuesday, Dec 1" resolve correctly) and reports the weekday it saw; a row whose computed date falls on a different weekday is dropped, as are virtual-only events, closures/changed hours, private events and "% off" sales. A clock time before 08:00 sends the row to review (usually a typo on the source page). An event row at a different street address than the source's pinned venue (or any row, for a source with no pinned venue) is attached to a venue we already have when the street matches and the names share a distinctive word (`venueResolve.js` `resolveVenue`, e.g. "McNally Jackson Seaport" → our "McNally Jackson Booksellers" at 4 Fulton Street) — so a branch or a known off-site host doesn't become a duplicate pin. A row with no venue name of its own takes the one venue at that address, or else goes to review — it may be an off-site event (a bookstore's book club at the library).

**`event_sources.fallback_category_hints`** (migration `20261214000000_bookstore_sources.sql`) gives a source's events a category only when `classify.js` found nothing more specific.

### Exhibitions (museums and galleries)

`event_sources.content_kind = 'exhibitions'` marks a museum/gallery "Exhibitions" / "On view" page. Those rows are stored with `events.event_kind = 'exhibition'`: a date range (opening day → closing day, pinned to the market's timezone), shown in the apps for the whole run rather than only until opening day. Requires `supabase/migrations/20261203000000_add_exhibitions.sql`.

- **Extraction:** JSON-LD (`ExhibitionEvent`, e.g. David Zwirner) when present, otherwise one Gemini call on page text that keeps each listing's `[link: …]`/`[img: …]` inline (`genericurl/extract/annotatedText.js`, `llmExhibitions.js`) so every show gets its own detail URL and image. Other-city shows (Pace/Zwirner/Gagosian list London, Paris, Seoul) are filtered out; "Through May 10" with no opening date stores the first-seen day as the start.
- **Detail pages:** each new show's own page is fetched once (plain HTTP, ≤15 per source per run) to fill a missing opening date, image, or description (`genericurl/enrichDetail.js`).
- **Venue pinning:** `event_sources.venue_id` applies that venue's name/address to every row (the generic version of `dia.js`'s hardcoded venue).
- **Curated seed:** `npm run seed-art-sources` (`pipelines/seed-sources.js --config=config/art-sources.json`) dry-runs every entry in `config/art-sources.json` and writes a report to `logs/`; `npm run seed-art-sources -- --commit --from-report=logs/<report>.json` inserts the ones that passed as `active` without re-extracting (re-running would repeat paid Apify renders). `--only=<text>` and `--skip-headless` narrow a run.
- **Discovery:** `npm run discover-art-sources -- --limit=50` (`pipelines/discover-sources.js --profile=art`) finds exhibitions/events links on Visual Arts & Museums venues' own websites, test-extracts the best one per venue, and with `--commit` saves passing ones as `candidate` (review with `supabase/reviews/event_sources_review.sql`). It never renders — bot-walled sites are reported as `needs_headless` for a per-site decision.
- **Onboarding one URL:** `npm run onboard-source <url> [market] -- --kind=exhibitions [--render=headless] [--venue-id=<id>] [--dry-run]`.
- **Aggregator:** `scrapers/galleriesnow.js` reads galleriesnow.net's NYC listing (~60 current shows, ~45 galleries) and attaches each show to the gallery venue we already have by street address + name (`scrapers/lib/venueResolve.js`); `insert_event`'s exhibition dedup folds it together with the gallery's own copy of the same show.

### Bookstores

Independent bookstores' events pages (author talks, launches, readings, book clubs) are ordinary `content_kind = 'events'` sources with `fallback_category_hints = ['Talks & Education']`.

- **Platforms seen (2026-12):** Bookmanager (Books Are Magic, Community Bookstore, Book Club Bar, Astoria Bookshop) and Square Online (Mil Mundos) sites are JavaScript-only shells, and McNally Jackson is bot-walled — these are `render: headless`, re-rendered every 72 hours. IndieCommerce/Drupal stores behind a Cloudflare challenge (Greenlight, Word, Strand, Center for Fiction, Literati) could not be rendered through Apify; a store that tickets through Eventbrite is read from its Eventbrite organizer page instead (`eventbrite.com/o/<slug>-<id>`, parsed by `adapters/eventbrite.js` from the page's `upcomingEvents` array — Literati). Wix Events pages (Cafe con Libros) are read from their "Add to calendar" links with no LLM call; WordPress sites with The Events Calendar go through `adapters/tribe.js`; hand-edited WordPress/Squarespace/Shopify pages go through the LLM tiers.
- **Stores with no venue row** take `venue: {name, address}` in the config; `--commit` creates the venue through `upsertVenue`, geocodes it, and pins the source to it — but refuses if any venue already sits at that street address (it may be named differently: Book Club Bar is our "Book Club"), printing it so you can set `venue_id` instead.
- **Literary calendars:** the Detroit Literary Calendar (a public Google Calendar embedded on a WordPress page) is read through `adapters/googleCalendar.js` — any page embedding a public Google Calendar works the same way.
- **Chains sharing one website:** don't give every branch the chain's `website_url` — `merge_cross_name_duplicate_venues` merges venues with the same website domain within 2 km, and McNally Jackson's SoHo, Seaport and City Point stores are about 2.1–2.4 km apart.
- **Curated seed:** `npm run seed-bookstore-sources` (dry run + report in `logs/`, with each row's categories and review flag), then `-- --commit --from-report=logs/<report>.json`.
- **Discovery:** `npm run discover-bookstore-sources -- --market=nyc --limit=50` checks bookstore venues' own websites, reports each site's platform, and with `--commit` saves passing ones (average confidence ≥ 0.5; 0.6 for the art profile) as `candidate`.

### Venue locations

`npm run fix-venue-locations` audits every displayable or live venue against Mapbox and writes a report to `logs/`; `-- --commit --from-report=<report>` applies exactly what was reviewed. It moves a pin only on evidence: rounded (~1 km) or shared pins are re-geocoded from the venue's own street address; pins Mapbox placed from vague text are matched by name through the Search Box API (name must match, place must be in the venue's own city/borough). Street numbers are added from the pin only for exact pins (OSM, Eventbrite, Luma, NYC Parks) and never for parks/open spaces, area pins or placeholders. A city/ZIP that contradicts a printed street address is only changed if that address doesn't land on the pin — otherwise it's reported as `address_pin_conflict` for a person. The printed `address` (half of `upsert_venue`'s match key) is rewritten only when it was wrong or a placeholder, and only for exact-pin sources or venues with no events in 60 days (`text_kept` otherwise).

Related ingestion guards: `upsertVenue` ignores coordinates rounded to 2 decimals (Resident Advisor sends some) so geocoding uses the street address; `geocodeAddress` rejects a result whose state differs from the state named in the address; `runner.js` keeps a row's own valid `market` (genericurl rows carry their source's market) instead of overwriting it with the run's.

### Closed venues

A permanently closed venue gets `permanently_closed_at` set (migration `20261218000000_add_venue_closure.sql`); `venue_display_ok()` then hides it and its events. Close rather than delete: OSM and other sources keep listing closed shops for years, so a deleted row is recreated by the next scrape, whereas `upsert_venue` matches the closed row and never touches the closure columns.

Detection (`db/venue-closure.js`) runs on displayed places with no live events — upcoming events are proof of life — and each runner pass checks up to 150 of them, rechecking each every 90 days. Every signal only queues a row in `venue_closure_flags` for a person:

| Signal | Meaning | Reliability (2026-12-08 survey of 866 sites) |
|---|---|---|
| `closed_text` | Site says the place closed ("closed its doors", "thank you for 13 years"…; not "the exhibition has closed") | 5/5 real |
| `domain_hijacked` / `domain_parked` | Domain lapsed; now casino/slot spam or for sale | 7 found. Link, domain logo and spam description are cleared automatically, and the domain is blocked from re-attaching (`db/blocked-websites.js`, used by the funnel and local-spots) |
| `website_dead` | Domain doesn't resolve, or home page is 404/409/410 (HTTPS handshake failures retried over HTTP) | Noisy: renamed/moved places too (Grey Art Gallery) |
| `website_mismatch` | Home page belongs to someone else now | Mostly wrong links on neighborhood pins rather than closures |

Review with `npm run audit-venue-closures -- --report`, then `npm run set-venue-closed -- --ids … --close --note "…"` or `--open`. The planned strong, automatic signal is Google Places `businessStatus` — see [`docs/google-places-plan.md`](../../docs/google-places-plan.md).

### Adding a one-off source

Both NYC and Metro Detroit grow over time by adding links to specific organizations'/venues' event pages, one at a time. There are two ways to add one, in order of how much work they cost:

1. **Try onboarding it for free first:** `npm run onboard-source <url> [market]` (market defaults to `nyc`). Several classes of site — anything with schema.org JSON-LD, or built on Luma/Eventbrite/Partiful/Webflow — already work with zero code. If it clears the quality bar, it's saved as a `candidate` in `event_sources`; promote it per [Generic-URL event sources](#generic-url-event-sources) above and you're done.
2. **If it doesn't clear the bar, write a small dedicated scraper file**, registered directly in `pipelines/runner.js`'s `SCRAPERS` array (the pattern every scraper above this section follows — no base class, just `export const name`/`envKey`/`markets` + `fetchEvents(marketSlug)`). Pick the cheapest approach that actually fits the site, in this order:
   - **A direct JSON/API endpoint** the site's own frontend already calls (check the page source or network tab) — hit it directly rather than fighting `genericurl`'s LLM tiers for data that's already structured. If the site runs WordPress's "The Events Calendar" plugin, reuse `scrapers/lib/tribeEvents.js` (`easternmarket.js` pattern) — it's common enough to be worth checking for by default on any new WordPress-looking link.
   - **Static HTML with no JSON-LD/microdata** — a small dedicated cheerio scraper (`icp.js`/`bbg.js` pattern).
   - **The site returns 403/blocks plain fetch entirely** (a Cloudflare managed challenge or similar) — reuse `scrapers/lib/fetchViaApify.js` (`dia.js`/`umma.js` pattern) rather than adding a new local headless-browser dependency.

Either way, confirm it actually works before trusting it on the nightly schedule: `node pipelines/scrape.js <name> --skip-geocode` and read the console output.

---

## Data model

`events` and `venues` carry a wide field set so multi-source data can be deduplicated, searched, and displayed consistently. Coverage varies by source because not every field exists in every source's raw data — see the per-scraper notes above for what each one actually supplies.

| Field | Populated by | Notes |
|---|---|---|
| `external_id` | Most scrapers | Source's own event id, extracted from the URL or API response. Reddit non-self-posts (linking out to a third-party site) can't supply this. |
| `duplicate_group_id` | `recompute_duplicate_groups()` SQL function | Exact match on `normalized_title` + calendar date across different sources. Recomputed from scratch every scrape run (single set-based `UPDATE`, no per-row JS loop) — group ids are stable (smallest event id in the group) but may be reassigned as new matches appear. Intentionally conservative: no fuzzy string matching, so it under-detects rather than over-merges distinct events. |
| `normalized_title` / `normalized_venue_name` | `runner.js`, centrally | Lowercased, punctuation-stripped. Computed automatically for every event/venue — scrapers never need to supply this. |
| `search_text` | `runner.js`, centrally | Concatenation of title + description + venue + tags + category, lowercased. |
| `recurrence_rule` | `bbg.js` only | RFC 5545 RRULE string, built when a scraper detects a recurring weekday pattern ("Wednesdays & Fridays"). No other source exposes recurring schedules in a parseable way. |
| `address_line` / `city` / `region` / `postal_code` / `country` | Most scrapers, via `splitUSAddress()` | Best-effort split of the free-text address. Returns `null` rather than guessing when the format is ambiguous (e.g. a bare street line with no city/state at all). |
| `age_restriction` | `residentadvisor.js` (real data, RA's `minimumAge`), others (regex best-effort on free text for "21+"/"18+"/"must be X") | |
| `ticket_url` | Every scraper (defaults to `source_url` in `runner.js` when not set) | No current source distinguishes a separate ticket-purchase link from its own event page. |
| `organizer_name` | `bbg.js` (= venue), `residentadvisor.js` (promoter), `nycopendata.js` (issuing city agency) | Other sources either don't expose an organizer or it would be the publisher rather than the organizer (e.g. Untapped Cities is a blog, not the event's organizer) — intentionally left `null` rather than populated with misleading data. |
| `image_source_url` | `runner.js`, centrally | Defaults to `source_url` whenever `image_url` is present — the event's own page is the practical "context" for the image on every current source. |
| `can_display` | `recomputeCanDisplay()` | Recomputed after every scrape (and after geocoding) from current state: venue has coordinates, event has a `start_time`, and `review_status` is `candidate` or `approved`. The `/api/events` endpoint filters on this directly. |
| `source_updated_at` | Not populated | No current source reliably exposes "last modified" separately from "when we fetched it." |
| `last_verified_at` | `runner.js`, centrally | Refreshed to the current scrape's timestamp every time a source_url is seen again, whether that's a fresh insert or a re-scraped duplicate — this is the freshness signal for "is this listing still live." |
| `notes` | Not auto-populated | Free-form field reserved for manual moderator annotations. |
| `venue_opening_hours` | `museums.js` | Raw OSM `opening_hours` string (e.g. `"Mo-Fr 10:00-17:00; Sa-Su 11:00-18:00"`), stored as-is — no other source provides structured hours. |
| `rating` / `review_count` | **Not in schema** | No current source provides ratings. The event detail panel's ratings UI is built and ready — add these columns plus a ratings source (Google Places, Yelp) to wire it up. |

Google Maps / Apple Maps links are generated client-side from `venue_address` at render time — no separate URL columns needed.
