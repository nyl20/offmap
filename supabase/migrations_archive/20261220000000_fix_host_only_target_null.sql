-- venue_host_only_target returned NULL for every venue with
-- permanence_source IS NULL (non-permanent, event-created venues) that
-- doesn't match the name rule: `NULL = 'evidence' AND true` is NULL, and
-- `false OR NULL` is NULL. recompute_venue_host_only selects rows where
-- `is_host_only IS DISTINCT FROM target`, which is true for NULL, and then
-- sets `is_host_only = NOT is_host_only`. So those ~600 rows flipped on
-- every call.
--
-- The runner calls the recompute twice per scrape (pre- and post-merge), so
-- the flips cancelled out and went unnoticed since 20261213000000. A single
-- call (npm run classify-venue-poi-types, 2026-12-10) exposed it: 511 rows
-- flipped and were flipped back by a second call.
--
-- Run AFTER 20261219000000_venue_business_type.sql. Same logic as that
-- version, with NULL-safe comparisons and a final coalesce.
--
-- After applying, run once to settle non-permanent venues on the name rule
-- (a one-time change), then confirm the dry run comes back empty:
--   select * from recompute_venue_host_only(false);
--   select count(*) from recompute_venue_host_only(true);   -- expect 0

create or replace function venue_host_only_target(v venues)
returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(
    venue_host_only_name_match(v.name)
    or (v.permanence_source is not distinct from 'evidence' and not venue_has_varied_programming(v))
    or (coalesce(v.permanence_source in ('legacy', 'evidence'), false) and venue_poi_says_host_only(v)),
    false);
$$;
