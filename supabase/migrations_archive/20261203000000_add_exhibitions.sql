-- Exhibitions as a first-class kind of event.
--
-- Problem (measured 2026-12-01): 918 Visual Arts & Museums venues, but only
-- 41 had any upcoming event and only 4 VAM rows were "on view" (started,
-- not ended). Exhibitions are the main thing museums and galleries offer,
-- yet nothing distinguished a 3-month show from a one-night event, so:
--   * the apps' "upcoming" queries (start_time >= now) hid a show the day
--     after it opened, and
--   * insert_event's same-occurrence dedup keys on an EXACT start_time,
--     which can't merge one show listed by two sources (e.g. GalleriesNow
--     and the gallery's own site) with slightly different opening dates.
--
-- This adds:
--   * events.event_kind            — 'event' (default) | 'exhibition'
--   * event_sources.content_kind   — 'events' | 'exhibitions': which
--                                    extraction prompt the genericurl
--                                    pipeline uses for this URL
--   * event_sources.min_recheck_hours — skip a source until this many hours
--                                    after last_checked_at (null = every
--                                    run). Used to keep paid headless
--                                    (Apify) renders to ~weekly.
--   * insert_event(p_event_kind)   — new trailing param, default 'event' so
--                                    every existing caller is unchanged;
--                                    exhibitions dedup on venue + title +
--                                    overlapping run instead of exact start.
--   * nearby_events(include_on_view) — also returns exhibitions that have
--                                    already opened but not yet closed.
--
-- purge_past_events already deletes on coalesce(end_time, start_time) < now()
-- (20261014000000), so running exhibitions are kept with no change there.

alter table events
  add column if not exists event_kind text not null default 'event'
    check (event_kind in ('event', 'exhibition'));

create index if not exists events_event_kind_end_time_idx
  on events (event_kind, end_time)
  where event_kind = 'exhibition';

alter table event_sources
  add column if not exists content_kind text not null default 'events'
    check (content_kind in ('events', 'exhibitions')),
  add column if not exists min_recheck_hours integer
    check (min_recheck_hours is null or min_recheck_hours > 0);

-- Drop the old signature first: adding a parameter with CREATE OR REPLACE
-- would create a second overload, and PostgREST can't pick between two
-- candidates when a caller omits the new (defaulted) argument.
drop function if exists insert_event(
  bigint, text, text, text, text, text, text[], text[], text[], text,
  timestamptz, timestamptz, text, text, text, boolean, text, text, text,
  text, text, text, text, text, text, timestamptz, text, real, text, uuid
);

create function insert_event(
  p_venue_id bigint,
  p_external_id text,
  p_title text,
  p_normalized_title text,
  p_description text,
  p_category text,
  p_tags text[],
  p_categories text[],
  p_sub_categories text[],
  p_search_text text,
  p_start_time timestamptz,
  p_end_time timestamptz,
  p_timezone text,
  p_recurrence_rule text,
  p_price_text text,
  p_is_free boolean,
  p_age_restriction text,
  p_ticket_url text,
  p_organizer_name text,
  p_image_url text,
  p_image_source_url text,
  p_image_credit text,
  p_image_license text,
  p_source_url text,
  p_source_name text,
  p_fetched_at timestamptz,
  p_review_status text,
  p_confidence_score real,
  p_notes text,
  p_submitted_by_user_id uuid default null,
  p_event_kind text default 'event'
)
returns boolean
language plpgsql
as $$
declare
  v_inserted boolean;
  v_existing_id bigint;
  v_kind text := coalesce(p_event_kind, 'event');
begin
  if v_kind = 'exhibition' then
    -- Same show at the same venue, listed under a different URL, whose run
    -- overlaps this one. Overlap (not exact start) because sources disagree
    -- on opening dates: one prints "Nov 6 – Jan 23", another only "Through
    -- Jan 23" (stored with start = the day it was first seen).
    select id into v_existing_id
    from events
    where venue_id = p_venue_id
      and event_kind = 'exhibition'
      and normalized_title = p_normalized_title
      and source_url <> p_source_url
      and review_status in ('candidate', 'approved')
      and p_normalized_title is not null
      and length(p_normalized_title) > 4
      and start_time <= coalesce(p_end_time, p_start_time)
      and coalesce(end_time, start_time) >= p_start_time
    order by id
    limit 1;
  else
    -- Same occurrence already stored under a different URL (see
    -- 20261118000000_merge_duplicate_event_urls.sql).
    select id into v_existing_id
    from events
    where venue_id = p_venue_id
      and normalized_title = p_normalized_title
      and start_time = p_start_time
      and source_url <> p_source_url
      and review_status in ('candidate', 'approved')
      and p_normalized_title is not null
      and length(p_normalized_title) > 4
    order by id
    limit 1;
  end if;

  if v_existing_id is not null then
    -- Fold the URL in, and let the second source fill gaps the first left
    -- (an aggregator listing often has no description; a museum's own page
    -- often has no image in its listing). Never overwrites a value.
    update events
    set alternate_source_urls = case
          when p_source_url = any(alternate_source_urls) then alternate_source_urls
          else array_append(alternate_source_urls, p_source_url)
        end,
        image_url   = coalesce(image_url, p_image_url),
        description = coalesce(description, p_description),
        end_time    = coalesce(end_time, p_end_time),
        last_verified_at = p_fetched_at
    where id = v_existing_id;

    return false;
  end if;

  insert into events (
    venue_id, external_id, title, normalized_title, description, category, tags,
    categories, sub_categories, search_text,
    start_time, end_time, timezone, recurrence_rule,
    price_text, is_free, age_restriction,
    ticket_url, organizer_name,
    image_url, image_source_url, image_credit, image_license,
    source_url, source_name, source_fetched_at,
    review_status, confidence_score, notes, submitted_by_user_id,
    event_kind
  ) values (
    p_venue_id, p_external_id, p_title, p_normalized_title, p_description, p_category, p_tags,
    p_categories, p_sub_categories, p_search_text,
    p_start_time, p_end_time, p_timezone, p_recurrence_rule,
    p_price_text, p_is_free, p_age_restriction,
    p_ticket_url, p_organizer_name,
    p_image_url, p_image_source_url, p_image_credit, p_image_license,
    p_source_url, p_source_name, p_fetched_at,
    p_review_status, p_confidence_score, p_notes, p_submitted_by_user_id,
    v_kind
  )
  on conflict (source_url) do nothing;

  v_inserted := found;

  -- Refresh last_verified_at every time this source_url is seen again,
  -- whether this was a fresh insert or a re-scraped duplicate.
  update events set last_verified_at = p_fetched_at where source_url = p_source_url;

  return v_inserted;
end;
$$;

-- Same privileges as every prior insert_event definition (ingestion runs
-- with the service_role key; never callable from a client).
revoke execute on function insert_event from public;
grant execute on function insert_event to service_role;

-- nearby_events: same drop-then-create reason as insert_event above.
drop function if exists nearby_events(double precision, double precision, integer, timestamptz);

create function nearby_events(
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
  order by e.start_time;
$$;
