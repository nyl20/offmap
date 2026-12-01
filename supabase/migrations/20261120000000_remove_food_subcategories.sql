-- Strips the stale Food/Brunch/Happy Hour/Tasting/Food Festival/Supper Club
-- sub_categories left over from before classify.js's Food & Drink rules were
-- removed (see 20261007000000_remove_food_drink_category.sql). That
-- migration only stripped the top-level 'Food & Drink' category —
-- sub_categories was never touched, and venues (permanent, union-only rows
-- — see upsert_venue) never self-correct once a stale value is unioned in,
-- so these six strings persisted indefinitely on any venue that had ever
-- hosted a matching event, even long after that event (and, for events
-- themselves, the row) was purged.
--
-- No "Other" placeholder subcategory is introduced here: a category with
-- zero sub_categories is already the overwhelmingly common shape in this
-- data (hundreds of venues carry a category via name-match or alias with no
-- accompanying sub-category), and the UI already renders that gracefully by
-- simply not showing a sub-category chip row — see
-- apps/web/src/components/home/category-drilldown.tsx's
-- `subcategories.length > 0 ? <SubcategoryChips .../> : null`.

update events
set sub_categories = array(
  select s from unnest(sub_categories) s
  where s not in ('Food', 'Brunch', 'Happy Hour', 'Tasting', 'Food Festival', 'Supper Club')
)
where sub_categories && array['Food', 'Brunch', 'Happy Hour', 'Tasting', 'Food Festival', 'Supper Club']::text[];

update venues
set sub_categories = array(
  select s from unnest(sub_categories) s
  where s not in ('Food', 'Brunch', 'Happy Hour', 'Tasting', 'Food Festival', 'Supper Club')
)
where sub_categories && array['Food', 'Brunch', 'Happy Hour', 'Tasting', 'Food Festival', 'Supper Club']::text[];

-- A handful of venues' only sub_category was one of the stale food strings
-- above, and were geocoded via OpenStreetMap with a single 'Arts & Crafts'
-- or 'Shopping' category — recomputing can_display picks those up under the
-- existing OSM-craft/shop-with-no-sub_category suspect gate (see
-- 20260830000000_add_venue_source_suspect_flag.sql's recompute_venue_can_display),
-- correctly hiding venues like a butcher shop or caterer that only ever
-- carried 'Arts & Crafts' as an artifact of local-spots.js's since-tightened
-- OSM craft=* query, not because they're genuinely an arts/crafts venue.
select recompute_venue_can_display();
select recompute_can_display();
