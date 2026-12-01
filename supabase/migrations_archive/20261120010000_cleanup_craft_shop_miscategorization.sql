-- Cleans up a handful of venues affected by local-spots.js's old, overly
-- broad OSM `craft=*` Overpass query — before it was tightened to an
-- explicit allowlist (pottery, jeweller, sculptor, printmaker, weaver), it
-- also matched unrelated craft=* service/retail trades (craft=butcher,
-- craft=brewery, etc.), which all collapsed to the same generic 'Craft'
-- hint and got upserted as permanent 'Arts & Crafts' venues. runner.js only
-- upserts, never deletes, so rows that no longer match the tightened query
-- are stuck with their stale, incorrect classification indefinitely. See
-- db/purge-service-trade-venues.js's isGenericOsmCraftShopVenue() and
-- findSuspectCraftShopVenues(), and db/venue-quality.js, which already
-- identify this exact pattern (report-only; this migration is the reviewed
-- action taken on that report).
--
-- Three different fixes, by case:
--
-- 1. Mud Genius (id 4531) — verified (via its own website) to be a genuine
--    paint-your-own-pottery studio, not junk. It's correctly tagged 'Arts &
--    Crafts' but was ingested before local-spots.js started tagging
--    craft=pottery with a specific sub-category, so it was stuck with an
--    empty sub_categories and consequently hidden by the OSM-craft-shop
--    suspect gate. Restore it to the same complete shape as every other
--    correctly-tagged pottery venue (MUGI Pottery, Gotham Pottery, Pottery
--    Studio 1: categories=['Arts & Crafts'], sub_categories=['Pottery']),
--    and clear the is_source_suspect flag the 20260830000000 backfill set
--    on it under the old shape heuristic, since it no longer matches that
--    shape.
update venues
set sub_categories = array['Pottery'], is_source_suspect = false
where id = 4531;

-- 2. Six venues verified (via their own websites) to be ordinary food,
--    catering, or retail businesses with zero connection to arts/crafts —
--    Lunch Runners (a lunch-delivery nonprofit), Cowgirl (a restaurant),
--    Marlow & Daughters (a butcher shop), Bunna Cafe (a cafe), Valentino
--    Food Market (a grocery), Poppy's Catering (a caterer). All already
--    had their stale 'Food' sub_category stripped in the prior migration
--    (20261120000000_remove_food_subcategories.sql); this removes the
--    remaining wrong top-level category outright rather than leaving a
--    dangling empty-categories-adjacent row hidden only by the display
--    gate. All have zero lifetime events.
update venues
set categories = '{}'::text[]
where id in (4661, 5647, 6108, 6109, 6262, 6666);

-- 3. Two venues matching the ingestion-time isIrrelevantVenueName() filter
--    (generic organizational meeting halls, not real browsable venues) that
--    predate that filter's existence — db/venue-quality.js's
--    findIrrelevantNamedVenues() documents this exact pattern as "near-zero
--    false-positive risk; safe to bulk-delete after a glance at the list."
--    Verified zero events reference either row.
delete from venues where id in (5331, 5359);

-- Recompute can_display immediately — both functions already require a
-- non-empty categories array (and the craft-shop suspect gate specifically
-- checks for this pattern), so this is what actually surfaces Mud Genius
-- again and hides the six food/retail venues now that their categories are
-- empty, rather than waiting for the next scrape cycle.
select recompute_venue_can_display();
select recompute_can_display();
