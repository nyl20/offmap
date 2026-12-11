-- Saved routes: a user's planned multi-stop routes from the Discover map's
-- route planner, listed under Saved → Routes and reopened on the map.
--
-- Only the stops are stored (ordered, with label + coordinates, and the
-- venue/event id when a stop is one of ours). The route line itself is not:
-- it's fetched again from Mapbox Directions when the route is opened, so a
-- saved route always follows current streets.
--
-- Run this BEFORE deploying the web app that reads it (Saved → Routes and
-- the planner's Save button query this table).
--
-- Safe to re-run.

create table if not exists saved_routes (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name              text not null check (char_length(btrim(name)) between 1 and 80),
  mode              text not null check (mode in ('driving', 'walking', 'cycling')),
  -- RouteStop[]: [{ key, label, sublabel?, lat, lng, venueId?, eventId? }, …]
  stops             jsonb not null check (jsonb_typeof(stops) = 'array' and jsonb_array_length(stops) between 2 and 25),
  distance_meters   double precision,
  duration_seconds  double precision,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index if not exists saved_routes_user_created_idx on saved_routes (user_id, created_at desc);

alter table saved_routes enable row level security;

-- Owner-only, same as saved_events / saved_venues.
drop policy if exists "Users manage own saved routes" on saved_routes;
create policy "Users manage own saved routes" on saved_routes
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create or replace function saved_routes_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists saved_routes_touch_updated_at on saved_routes;
create trigger saved_routes_touch_updated_at
  before update on saved_routes
  for each row execute function saved_routes_touch_updated_at();
