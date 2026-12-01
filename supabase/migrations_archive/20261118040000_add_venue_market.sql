-- Adds the market (city/region) dimension to venues, in support of the
-- Metro Detroit expansion (see packages/shared/src/markets.ts for the
-- canonical config this column's values must match).
--
-- A plain `market text` column, not a lookup table and not derived from the
-- existing free-text `city`/`region` columns — matches this schema's
-- existing style for small controlled vocabularies (categories/sub_categories
-- are plain text[] validated by convention, not normalized tables), and
-- `city`/`region` are scraper/geocoder-dependent free text ("Brooklyn",
-- "Ann Arbor", "Troy", or null) with no reliable 1:1 mapping to a market.
--
-- The DEFAULT backfills every existing row (all of which are in fact NYC
-- venues today) without a full table rewrite (Postgres 11+ applies a
-- non-volatile DEFAULT to existing rows as metadata-only).
alter table venues
  add column market text not null default 'nyc'
    check (market in ('nyc', 'metro-detroit'));

-- Becomes a primary filter predicate on venue/event queries once the query
-- layer (packages/db/src/queries.ts) is updated to filter by market.
create index idx_venues_market on venues (market);

-- upsert_venue gains a trailing p_market parameter. CREATE OR REPLACE
-- FUNCTION does NOT replace a function when the parameter list changes — it
-- silently creates a second overload, which is exactly what
-- 20260903000001_fix_upsert_venue_overload_conflict.sql already had to fix
-- once (that migration's own unqualified revoke/grant failed with "function
-- name is not unique"). So: explicitly drop the current 19-argument
-- overload by its exact type signature first, then re-assert the function
-- with the new 20-argument signature, and grant using that same explicit
-- signature so there's never ambiguity.
drop function if exists upsert_venue(
  text, text, text, text, text, text, text, text, text,
  text[], text[], double precision, double precision, text, real,
  uuid, text, text, text
);

create or replace function upsert_venue(
  p_name text,
  p_address text,
  p_address_line text,
  p_city text,
  p_region text,
  p_postal_code text,
  p_country text,
  p_normalized_venue_name text,
  p_venue_opening_hours text,
  p_categories text[],
  p_sub_categories text[],
  p_lat double precision,
  p_lng double precision,
  p_geocode_provider text,
  p_geocode_confidence real,
  p_submitted_by_user_id uuid default null,
  p_website_url text default null,
  p_image_url text default null,
  p_description text default null,
  p_market text default 'nyc'
)
returns bigint
language plpgsql
as $$
declare
  v_id bigint;
  v_location geography(point, 4326);
  v_is_suspect boolean;
begin
  if p_lat is not null and p_lng is not null then
    v_location := st_setsrid(st_makepoint(p_lng, p_lat), 4326)::geography;
  end if;

  v_is_suspect := (
    p_geocode_provider = 'OpenStreetMap'
    and cardinality(p_categories) = 1
    and p_categories && array['Arts & Crafts', 'Shopping']::text[]
    and coalesce(array_length(p_sub_categories, 1), 0) = 0
  );

  insert into venues (
    name, address, address_line, city, region, postal_code, country,
    normalized_venue_name, venue_opening_hours, categories, sub_categories,
    location, geocode_provider, geocode_confidence, geocoded_at,
    is_source_suspect, submitted_by_user_id,
    website_url, image_url, description, market
  ) values (
    p_name, p_address, p_address_line, p_city, p_region, p_postal_code, p_country,
    p_normalized_venue_name, p_venue_opening_hours, p_categories, p_sub_categories,
    v_location,
    case when v_location is not null then p_geocode_provider end,
    case when v_location is not null then p_geocode_confidence end,
    case when v_location is not null then now() end,
    v_is_suspect, p_submitted_by_user_id,
    p_website_url, p_image_url, p_description, p_market
  )
  on conflict (lower(trim(name)), lower(regexp_replace(trim(address), '\s+', ' ', 'g'))) do update set
    address_line          = coalesce(venues.address_line, excluded.address_line),
    city                  = coalesce(venues.city, excluded.city),
    region                = coalesce(venues.region, excluded.region),
    postal_code           = coalesce(venues.postal_code, excluded.postal_code),
    country               = coalesce(venues.country, excluded.country),
    normalized_venue_name = coalesce(venues.normalized_venue_name, excluded.normalized_venue_name),
    venue_opening_hours   = coalesce(venues.venue_opening_hours, excluded.venue_opening_hours),
    categories            = coalesce((select array_agg(distinct c) from unnest(venues.categories || excluded.categories) c), '{}'),
    sub_categories        = coalesce((select array_agg(distinct c) from unnest(venues.sub_categories || excluded.sub_categories) c), '{}'),
    location              = coalesce(venues.location, excluded.location),
    geocode_provider      = coalesce(venues.geocode_provider, excluded.geocode_provider),
    geocode_confidence    = coalesce(venues.geocode_confidence, excluded.geocode_confidence),
    geocoded_at           = coalesce(venues.geocoded_at, excluded.geocoded_at),
    submitted_by_user_id  = coalesce(venues.submitted_by_user_id, excluded.submitted_by_user_id),
    website_url           = coalesce(venues.website_url, excluded.website_url),
    image_url             = coalesce(venues.image_url, excluded.image_url),
    description           = coalesce(venues.description, excluded.description),
    -- market is deliberately NOT updated on conflict: set once at first
    -- insert, never changed by a later conflicting upsert. Can't matter in
    -- practice anyway — merge_duplicate_venues()/merge_cross_name_duplicate_venues()
    -- already require st_dwithin(..., 75) (75 meters), so a NYC and Detroit
    -- row can never collide on the same (name, address) pair either.
    is_source_suspect     = venues.is_source_suspect or (
      excluded.geocode_provider = 'OpenStreetMap'
      and cardinality(excluded.categories) = 1
      and excluded.categories && array['Arts & Crafts', 'Shopping']::text[]
      and coalesce(array_length(excluded.sub_categories, 1), 0) = 0
    )
  returning id into v_id;

  return v_id;
end;
$$;

revoke execute on function upsert_venue(
  text, text, text, text, text, text, text, text, text,
  text[], text[], double precision, double precision, text, real,
  uuid, text, text, text, text
) from public;

grant execute on function upsert_venue(
  text, text, text, text, text, text, text, text, text,
  text[], text[], double precision, double precision, text, real,
  uuid, text, text, text, text
) to service_role;
