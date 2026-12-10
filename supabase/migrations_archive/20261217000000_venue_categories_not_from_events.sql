-- Events stop adding categories to venues that a venue-level source defined.
--
-- Run AFTER 20261213000000_venue_series_evidence.sql (reads
-- venues.permanence_source; merge_venue_into below starts from that
-- version), and BEFORE deploying the ingestion code that passes
-- p_categories_from_event (db/funnel.js). The JS falls back to the old call
-- if this hasn't run, so the order only matters for the fix taking effect.
--
-- Problem: upsert_venue() unions every incoming category into the stored
-- array, and event rows classify from the EVENT's text and source labels.
-- Queens Museum (4302) is inside Flushing Meadows Corona Park, so NYC Parks
-- lists programs there; one tagged "Nature"/"Garden"/"Wildlife" mapped to
-- category 'Nature' (scrapers/nycparks.js) → 'Outdoors & Nature'
-- (classify.js CATEGORY_ALIASES), and that stuck to the museum for good —
-- even after the event itself was purged. Same for Arsenal, Lefferts
-- Historic House, Conference House Museum and other Parks-run buildings.
--
-- Rule: when the incoming row is an event (p_categories_from_event) and the
-- stored venue was defined by a venue-level source — permanence_source
-- 'curated' or 'venue_scraper' — and already has categories, the venue's
-- categories/sub_categories are left alone. The event keeps its own
-- categories, so it still shows under Outdoors; the museum doesn't.
--
-- Unchanged on purpose:
--   * Venues that only exist through their events (permanence_source null,
--     'evidence', 'legacy', 'organizer') still accumulate event categories:
--     venue_display_ok() requires a non-empty categories array, and events
--     are their only source of one.
--   * A venue-level venue with EMPTY categories still takes event categories
--     (otherwise it could never display).
--   * Venue-only scraper re-runs (p_categories_from_event = false) still
--     union, as before.
--   * categories_locked still wins over everything.
--
-- Already-polluted venues are not rewritten here (which category came from
-- which event isn't recoverable after purge) — review them with
-- pipelines/set-venue-category.js or reclassify-venues.js.

-- ------------------------------------------------------------ helper ---

create or replace function venue_categories_defined_by_place(p_source text, p_categories text[])
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(p_source in ('curated', 'venue_scraper'), false)
     and coalesce(array_length(p_categories, 1), 0) > 0;
$$;

-- ------------------------------------------------------- upsert_venue ---
-- Identical to 20261202020000_add_venue_category_provenance.sql except the
-- new trailing p_categories_from_event parameter and the categories /
-- sub_categories lines. Adding a parameter makes a new overload, so the
-- 20-argument version is dropped by exact signature first (see
-- 20260903000001_fix_upsert_venue_overload_conflict.sql). The default keeps
-- every existing caller valid.

drop function if exists upsert_venue(
  text, text, text, text, text, text, text, text, text,
  text[], text[], double precision, double precision, text, real,
  uuid, text, text, text, text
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
  p_market text default 'nyc',
  p_categories_from_event boolean default false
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

  v_is_suspect := coalesce(
    p_geocode_provider = 'OpenStreetMap'
    and cardinality(p_categories) = 1
    and p_categories && array['Arts & Crafts', 'Shopping']::text[]
    and coalesce(array_length(p_sub_categories, 1), 0) = 0,
    false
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
    categories            = case
                              when venues.categories_locked then venues.categories
                              when p_categories_from_event
                                and venue_categories_defined_by_place(venues.permanence_source, venues.categories)
                                then venues.categories
                              else coalesce((select array_agg(distinct c) from unnest(venues.categories || excluded.categories) c), '{}') end,
    sub_categories        = case
                              when venues.categories_locked then venues.sub_categories
                              when p_categories_from_event
                                and venue_categories_defined_by_place(venues.permanence_source, venues.categories)
                                then venues.sub_categories
                              else coalesce((select array_agg(distinct c) from unnest(venues.sub_categories || excluded.sub_categories) c), '{}') end,
    location              = coalesce(venues.location, excluded.location),
    geocode_provider      = coalesce(venues.geocode_provider, excluded.geocode_provider),
    geocode_confidence    = coalesce(venues.geocode_confidence, excluded.geocode_confidence),
    geocoded_at           = coalesce(venues.geocoded_at, excluded.geocoded_at),
    submitted_by_user_id  = coalesce(venues.submitted_by_user_id, excluded.submitted_by_user_id),
    website_url           = coalesce(venues.website_url, excluded.website_url),
    image_url             = coalesce(venues.image_url, excluded.image_url),
    description           = coalesce(venues.description, excluded.description),
    -- market is deliberately NOT updated on conflict: set once at first
    -- insert, never changed by a later conflicting upsert.
    is_source_suspect     = venues.is_source_suspect or coalesce(
      excluded.geocode_provider = 'OpenStreetMap'
      and cardinality(excluded.categories) = 1
      and excluded.categories && array['Arts & Crafts', 'Shopping']::text[]
      and coalesce(array_length(excluded.sub_categories, 1), 0) = 0,
      false
    )
  returning id into v_id;

  return v_id;
end;
$$;

revoke execute on function upsert_venue(
  text, text, text, text, text, text, text, text, text,
  text[], text[], double precision, double precision, text, real,
  uuid, text, text, text, text, boolean
) from public;
grant execute on function upsert_venue(
  text, text, text, text, text, text, text, text, text,
  text[], text[], double precision, double precision, text, real,
  uuid, text, text, text, text, boolean
) to service_role;

-- --------------------------------------------------- merge_venue_into ---
-- Identical to 20261213000000_venue_series_evidence.sql except categories /
-- sub_categories: when exactly one side's categories were defined by a
-- venue-level source, that side wins instead of unioning in the other
-- (event-accumulated) side. Locks still win first; otherwise union as before.

create or replace function merge_venue_into(p_winner_id bigint, p_loser_id bigint)
returns void
language plpgsql
as $$
begin
  update events set venue_id = p_winner_id where venue_id = p_loser_id;

  insert into venue_event_series (venue_id, series_key, is_exhibition, first_start, last_start, occurrences)
  select p_winner_id, series_key, is_exhibition, first_start, last_start, occurrences
  from venue_event_series where venue_id = p_loser_id
  on conflict (venue_id, series_key) do update set
    occurrences   = venue_event_series.occurrences + excluded.occurrences,
    is_exhibition = venue_event_series.is_exhibition or excluded.is_exhibition,
    first_start   = least(venue_event_series.first_start, excluded.first_start),
    last_start    = greatest(venue_event_series.last_start, excluded.last_start);

  update venues w set
    address_line          = coalesce(w.address_line, l.address_line),
    city                   = coalesce(w.city, l.city),
    region                 = coalesce(w.region, l.region),
    postal_code            = coalesce(w.postal_code, l.postal_code),
    neighborhood           = coalesce(w.neighborhood, l.neighborhood),
    venue_opening_hours    = coalesce(w.venue_opening_hours, l.venue_opening_hours),
    description            = coalesce(w.description, l.description),
    phone                  = coalesce(w.phone, l.phone),
    image_url              = coalesce(w.image_url, l.image_url),
    website_url            = coalesce(w.website_url, l.website_url),
    location               = coalesce(w.location, l.location),
    geocode_provider       = coalesce(w.geocode_provider, l.geocode_provider),
    geocode_confidence     = coalesce(w.geocode_confidence, l.geocode_confidence),
    geocoded_at            = coalesce(w.geocoded_at, l.geocoded_at),
    is_permanent           = w.is_permanent or l.is_permanent,
    permanence_source      = case
                               when permanence_source_rank(l.permanence_source) > permanence_source_rank(w.permanence_source)
                                 then l.permanence_source
                               else w.permanence_source end,
    is_source_suspect      = w.is_source_suspect or l.is_source_suspect,
    lifetime_event_count   = w.lifetime_event_count + l.lifetime_event_count,
    had_recurring_event    = w.had_recurring_event or l.had_recurring_event,
    last_event_at          = greatest(w.last_event_at, l.last_event_at),
    live_event_count       = w.live_event_count + l.live_event_count,
    categories             = case
                               when w.categories_locked then w.categories
                               when l.categories_locked then l.categories
                               when venue_categories_defined_by_place(w.permanence_source, w.categories)
                                 and not venue_categories_defined_by_place(l.permanence_source, l.categories)
                                 then w.categories
                               when venue_categories_defined_by_place(l.permanence_source, l.categories)
                                 and not venue_categories_defined_by_place(w.permanence_source, w.categories)
                                 then l.categories
                               else coalesce((select array_agg(distinct c) from unnest(w.categories || l.categories) c), '{}') end,
    sub_categories         = case
                               when w.categories_locked then w.sub_categories
                               when l.categories_locked then l.sub_categories
                               when venue_categories_defined_by_place(w.permanence_source, w.categories)
                                 and not venue_categories_defined_by_place(l.permanence_source, l.categories)
                                 then w.sub_categories
                               when venue_categories_defined_by_place(l.permanence_source, l.categories)
                                 and not venue_categories_defined_by_place(w.permanence_source, w.categories)
                                 then l.sub_categories
                               else coalesce((select array_agg(distinct c) from unnest(w.sub_categories || l.sub_categories) c), '{}') end,
    primary_category       = case
                               when w.categories_locked then w.primary_category
                               when l.categories_locked then l.primary_category
                               else coalesce(w.primary_category, l.primary_category) end,
    categories_source      = case
                               when w.categories_locked then w.categories_source
                               when l.categories_locked then l.categories_source
                               else w.categories_source end,
    categories_reviewed_at = greatest(w.categories_reviewed_at, l.categories_reviewed_at),
    categories_locked      = w.categories_locked or l.categories_locked,
    is_host_only           = case
                               when w.host_only_locked then w.is_host_only
                               when l.host_only_locked then l.is_host_only
                               else w.is_host_only end,
    host_only_locked       = w.host_only_locked or l.host_only_locked
  from venues l
  where w.id = p_winner_id and l.id = p_loser_id;

  delete from venues where id = p_loser_id;

  perform refresh_venue_series_counts(p_winner_id);
end;
$$;
