-- Restaurants, cafés and plain bars that became places off their events
-- become event locations (is_host_only) instead. 2026-12-10.
--
-- Run AFTER 20261213000000_venue_series_evidence.sql (redefines its
-- venue_host_only_target). Safe to run before or after the ingestion deploy:
-- db/venue-poi-type.js skips itself until venues.poi_categories exists.
--
-- Why: venues created from events take their categories from those events
-- (they have no other source; see 20261217000000). Spicy Moon, a Szechuan
-- restaurant, became a green "Arts & Performance › Comedy" place from two
-- Partiful events under the old 2-events rule and was grandfathered as
-- permanence_source = 'legacy'. offmap has no food category, so a
-- restaurant can never be a correctly labelled place. Its events should
-- still show, with the restaurant as their location.
--
-- The runner records each event-derived place's business type from Mapbox
-- Search Box (poi_category_ids of the same-named place within 150 m of the
-- pin) into poi_categories. venue_poi_says_host_only() turns that into the
-- host-only decision. Kept in sync with poiSaysHostOnly() in
-- data/ingestion/db/venue-poi-type.js.
--
-- Only 'legacy' and 'evidence' venues are subject to it: OSM/venue-scraper
-- and curated venues were added for what they are. host_only_locked still
-- overrides everything (npm run set-venue-host-only -- --ids N --host-only false).

alter table venues add column if not exists poi_categories text[];
alter table venues add column if not exists poi_checked_at timestamptz;

comment on column venues.poi_categories is
  'Mapbox Search Box poi_category_ids of the matched business (e.g. {food,food_and_drink,restaurant}); empty array = looked up, no match. Set by data/ingestion/db/venue-poi-type.js.';
comment on column venues.poi_checked_at is
  'When poi_categories was last looked up. Rechecked after 180 days.';

create or replace function venue_poi_says_host_only(v venues)
returns boolean
language sql
stable
set search_path = public
as $$
  with t as (
    select
      coalesce(v.poi_categories, '{}') as ids,
      coalesce(v.categories, '{}') as cats
  ),
  k as (
    select
      cats,
      cardinality(ids) > 0 as known,
      -- The business is itself a venue: never overridden.
      exists (select 1 from unnest(ids) i where i ~ '^(night_club|nightclub|music_venue|live_music_venue|jazz_club|comedy_club|karaoke|theater|theatre|performing_arts_theater|concert_hall|event_space|event_venue|entertainment|art_gallery|museum|cinema|book_store|bookstore|dance_hall)$') as is_venue,
      exists (select 1 from unnest(ids) i where i ~ '^(restaurant|.+_restaurant|fast_food|diner|deli|pizza|pizzeria|steakhouse|taqueria)$') as is_restaurant,
      exists (select 1 from unnest(ids) i where i ~ '^(cafe|coffee|coffee_shop|tea_house|bakery|ice_cream|dessert_shop|juice_bar|donut_shop|bagel_shop)$') as is_cafe,
      exists (select 1 from unnest(ids) i where i ~ '^(bar|pub|.+_bar|beer_garden|brewery|winery|distillery|nightlife)$') as is_drink
    from t
  )
  select case
    when not known or is_venue then false
    -- Restaurant: never a place unless it runs club nights.
    when is_restaurant and not is_drink then not ('Nightlife' = any(cats))
    -- Café: a place only with varied programming.
    when is_cafe and not is_drink then not venue_has_varied_programming(v)
    -- Bar: a place when it's a Nightlife/Music spot or has varied programming.
    when is_drink then not ('Nightlife' = any(cats) or 'Music' = any(cats))
                       and not venue_has_varied_programming(v)
    else false
  end
  from k;
$$;

revoke execute on function venue_poi_says_host_only(venues) from public;
grant execute on function venue_poi_says_host_only(venues) to service_role;

-- 20261213000000's target plus the business-type clause. recompute_venue_host_only
-- (unchanged) reads this, stays two-way, and skips host_only_locked rows.
create or replace function venue_host_only_target(v venues)
returns boolean
language sql
stable
set search_path = public
as $$
  select venue_host_only_name_match(v.name)
      or (v.permanence_source = 'evidence' and not venue_has_varied_programming(v))
      or (v.permanence_source in ('legacy', 'evidence') and venue_poi_says_host_only(v));
$$;

-- After applying, the next scrape fills poi_categories (100 venues per run),
-- or backfill all ~530 now from data/ingestion:
--   npm run classify-venue-poi-types -- --all
-- then preview / apply:
--   select * from recompute_venue_host_only(true);
--   select * from recompute_venue_host_only(false);
