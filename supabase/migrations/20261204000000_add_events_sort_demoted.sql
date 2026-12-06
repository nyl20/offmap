-- Sort NYC Parks events after events from every other source.
--
-- NYC Parks is the largest feed (784 of ~1,470 upcoming events on
-- 2026-12-01) and its listings are mostly low-signal, so ordering by
-- start_time alone let it crowd every limited list (home rails, search,
-- exhibitions) before other sources got a slot. Manually featured events
-- are exempt: a featured NYC Parks event still sorts with the featured
-- group.
--
-- PostgREST can only .order() by a column, not an expression like
-- (source_name = 'NYC Parks'), so the rank is a stored generated column.
-- Apps order by: is_featured desc, sort_demoted asc, <time> asc.
--
-- Requires 20261203000000_add_exhibitions.sql (nearby_events signature
-- below includes its include_on_view param). Apply BEFORE deploying the web
-- app: packages/db/src/queries.ts orders by sort_demoted, and ordering by a
-- missing column fails every event query.

alter table events
  add column if not exists sort_demoted boolean
    generated always as (coalesce(source_name = 'NYC Parks', false) and not is_featured) stored;

-- nearby_events: same body as 20261203000000, only the ORDER BY changes.
-- Same signature and return type, so create or replace keeps its grants.
create or replace function nearby_events(
  lat double precision,
  lng double precision,
  radius_meters integer,
  starts_after timestamptz default now(),
  include_on_view boolean default true
)
returns setof events
language sql
stable
as $$
  select e.*
  from events e
  join venues v on v.id = e.venue_id
  where e.can_display
    and (
      e.start_time >= starts_after
      or (include_on_view and e.event_kind = 'exhibition' and e.end_time >= starts_after)
    )
    and v.location is not null
    and st_dwithin(v.location, st_setsrid(st_makepoint(lng, lat), 4326)::geography, radius_meters)
  order by e.is_featured desc, e.sort_demoted, e.start_time;
$$;
