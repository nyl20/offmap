-- Time windows for browsing ("When" filter on Home / Discover, Saved calendar).
--
-- 1. nearby_events gains `ends_before` and switches to an overlap test:
--    an event qualifies while it is still going on at `starts_after` and
--    starts before `ends_before`. Unknown ends get the same 3h grace as
--    getEventsByVenueIds / refresh_venue_live_event_counts; open-ended
--    exhibitions never end. Side effect (intended): events already in
--    progress now show on the map, like they already do on venue pages.
-- 2. search_events gains p_starts_after / p_ends_before with the same rule
--    (default: from now on, as before — plus in-progress events and shows
--    on view, which search used to miss).
-- 3. event_day_counts: events per local day, for the date picker's
--    "how busy is each day" dots.
--
-- Parameter lists change, so the old functions are dropped first (a plain
-- create or replace would add an overload and make calls ambiguous).
--
-- ALSO FOLDS IN 20261216000000_search_typo_fallback.sql, which turned out
-- not to be live (search_units had no has_synonyms column, and the first
-- attempt at this file failed on it): its search_units + search_venues are
-- copied below verbatim, and search_events here is its version plus the
-- time window. Don't run 20261216 separately — its old 4-argument
-- search_events would sit beside the 6-argument one and make calls
-- ambiguous.
--
-- Safe to re-run: every function is dropped (both old and new signatures)
-- or create-or-replaced. The web app already deployed falls back when
-- these don't exist yet, so this can run any time.

-- ── nearby_events ──────────────────────────────────────────────────────────

drop function if exists public.nearby_events(double precision, double precision, integer, timestamptz, boolean);
drop function if exists public.nearby_events(double precision, double precision, integer, timestamptz, boolean, timestamptz);

create function public.nearby_events(
  lat double precision,
  lng double precision,
  radius_meters integer,
  starts_after timestamptz default now(),
  include_on_view boolean default true,
  ends_before timestamptz default null
)
returns setof public.events
language sql
stable
as $$
  select e.*
  from public.events e
  join public.venues v on v.id = e.venue_id
  where e.can_display
    and coalesce(
          e.end_time,
          case when e.event_kind = 'exhibition' then 'infinity'::timestamptz
               else e.start_time + interval '3 hours' end
        ) >= starts_after
    and (ends_before is null or e.start_time < ends_before)
    and (include_on_view or e.event_kind <> 'exhibition' or e.start_time >= starts_after)
    and v.location is not null
    and st_dwithin(v.location, st_setsrid(st_makepoint(lng, lat), 4326)::geography, radius_meters)
  order by e.is_featured desc, e.sort_demoted, e.start_time;
$$;

grant execute on function public.nearby_events(double precision, double precision, integer, timestamptz, boolean, timestamptz)
  to anon, authenticated;

-- ── search_units + search_venues (from 20261216, verbatim) ─────────────────

drop function if exists public.search_units(jsonb);

create function public.search_units(p_units jsonb)
returns table (txt text, q tsquery, cats text[], subs text[], has_synonyms boolean)
language sql
immutable
as $$
  select txt, q, cats, subs, has_synonyms
  from (
    select
      coalesce(u->>'text', '') as txt,
      websearch_to_tsquery('english'::regconfig, concat_ws(' or ',
        nullif(u->>'text', ''),
        (select string_agg('"' || replace(t, '"', '') || '"', ' or ')
           from jsonb_array_elements_text(coalesce(u->'terms', '[]'::jsonb)) as t)
      )) as q,
      array(select jsonb_array_elements_text(coalesce(u->'categories', '[]'::jsonb))) as cats,
      array(select jsonb_array_elements_text(coalesce(u->'subCategories', '[]'::jsonb))) as subs,
      (jsonb_array_length(coalesce(u->'terms', '[]'::jsonb))
        + jsonb_array_length(coalesce(u->'categories', '[]'::jsonb))
        + jsonb_array_length(coalesce(u->'subCategories', '[]'::jsonb))) > 0 as has_synonyms
    from jsonb_array_elements(
      case when jsonb_typeof(p_units) = 'array' then p_units else '[]'::jsonb end
    ) as u
  ) x
  where numnode(q) > 0 or cardinality(cats) > 0 or cardinality(subs) > 0
$$;

grant execute on function public.search_units(jsonb) to anon, authenticated;

-- ── search_venues ──────────────────────────────────────────────────────────

create or replace function public.search_venues(
  p_query text,
  p_units jsonb,
  p_market text default null,
  p_limit int default 24
) returns setof public.venues
language sql
stable
security invoker
set search_path = public, extensions
as $$
  with units as (
    select
      u.*,
      (
        not u.has_synonyms
        and position(' ' in u.txt) = 0
        and length(u.txt) >= 5
        and not exists (
          select 1 from public.venues x
          where x.search_vector @@ u.q
            and x.is_permanent and not x.is_host_only
            and (p_market is null or x.market = p_market)
        )
      ) as fuzzy
    from public.search_units(p_units) u
  )
  select v.*
  from public.venues v
  cross join lateral (
    select
      bool_and(
        coalesce(v.search_vector @@ u.q, false)
        or v.categories && u.cats
        or v.sub_categories && u.subs
        or (u.fuzzy and word_similarity(u.txt, v.name) >= 0.4)
      ) as matched,
      bool_and(coalesce(v.search_vector @@ u.q, false)) as text_hit,
      sum(
        ts_rank(coalesce(v.search_vector, ''::tsvector), u.q)
        + case when u.fuzzy then word_similarity(u.txt, v.name) else 0 end
      ) as rank
    from units u
  ) m
  where v.is_permanent
    and not v.is_host_only
    and (p_market is null or v.market = p_market)
    and coalesce(m.matched, true)
  order by
    case
      when to_tsvector('english'::regconfig, v.name) @@ websearch_to_tsquery('english'::regconfig, coalesce(p_query, '')) then 0
      when coalesce(m.text_hit, false) then 1
      else 2
    end,
    coalesce(m.rank, 0) desc,
    v.is_featured desc,
    v.id
  limit greatest(coalesce(p_limit, 24), 1)
$$;

-- ── search_events ──────────────────────────────────────────────────────────
-- Body identical to 20261216000000_search_typo_fallback.sql except the two
-- time conditions.

drop function if exists public.search_events(text, jsonb, text, int);
drop function if exists public.search_events(text, jsonb, text, int, timestamptz, timestamptz);

create function public.search_events(
  p_query text,
  p_units jsonb,
  p_market text default null,
  p_limit int default 24,
  p_starts_after timestamptz default null,
  p_ends_before timestamptz default null
) returns setof public.events
language sql
stable
security invoker
set search_path = public, extensions
as $$
  with units as (
    select
      u.*,
      (
        not u.has_synonyms
        and position(' ' in u.txt) = 0
        and length(u.txt) >= 5
        and not exists (
          select 1 from public.events x
          where x.search_vector @@ u.q
            and coalesce(
                  x.end_time,
                  case when x.event_kind = 'exhibition' then 'infinity'::timestamptz
                       else x.start_time + interval '3 hours' end
                ) >= coalesce(p_starts_after, now())
            and (p_ends_before is null or x.start_time < p_ends_before)
        )
      ) as fuzzy
    from public.search_units(p_units) u
  )
  select e.*
  from public.events e
  join public.venues v on v.id = e.venue_id
  cross join lateral (
    select coalesce(e.search_vector, ''::tsvector)
      || to_tsvector('english'::regconfig,
           coalesce(array_to_string(e.categories, ' '), '') || ' '
           || coalesce(array_to_string(e.sub_categories, ' '), '')) as doc
  ) d
  cross join lateral (
    select
      bool_and(
        d.doc @@ u.q
        or e.categories && u.cats
        or e.sub_categories && u.subs
        or (u.fuzzy and (word_similarity(u.txt, e.title) >= 0.4 or word_similarity(u.txt, v.name) >= 0.4))
      ) as matched,
      bool_and(d.doc @@ u.q) as text_hit
    from units u
  ) m
  where coalesce(
          e.end_time,
          case when e.event_kind = 'exhibition' then 'infinity'::timestamptz
               else e.start_time + interval '3 hours' end
        ) >= coalesce(p_starts_after, now())
    and (p_ends_before is null or e.start_time < p_ends_before)
    and (p_market is null or v.market = p_market)
    and coalesce(m.matched, true)
  order by
    case
      when to_tsvector('english'::regconfig, e.title) @@ websearch_to_tsquery('english'::regconfig, coalesce(p_query, '')) then 0
      when coalesce(m.text_hit, false) then 1
      else 2
    end,
    e.is_featured desc,
    e.sort_demoted asc,
    e.start_time asc
  limit greatest(coalesce(p_limit, 24), 1)
$$;

grant execute on function public.search_events(text, jsonb, text, int, timestamptz, timestamptz) to anon, authenticated;

-- ── event_day_counts ───────────────────────────────────────────────────────
-- Events (not exhibitions — those are on every day of their run) per day
-- in p_tz, for events starting in [p_from, p_to). All-day rows (stamped
-- 00:00Z–23:5xZ, see isAllDay in packages/shared/src/format.ts) count on
-- their UTC date, which is the day they mean.

create or replace function public.event_day_counts(
  p_market text,
  p_from timestamptz,
  p_to timestamptz,
  p_tz text default 'America/New_York',
  p_category text default null
) returns table (day date, events int)
language sql
stable
security invoker
set search_path = public
as $$
  select
    case
      when (e.start_time at time zone 'UTC')::time = '00:00'
        and e.end_time is not null
        and extract(hour from e.end_time at time zone 'UTC') = 23
        and extract(minute from e.end_time at time zone 'UTC') >= 55
      then (e.start_time at time zone 'UTC')::date
      else (e.start_time at time zone p_tz)::date
    end as day,
    count(*)::int as events
  from public.events e
  join public.venues v on v.id = e.venue_id
  where e.can_display
    and e.event_kind <> 'exhibition'
    and e.start_time >= p_from
    and e.start_time < p_to
    and (p_market is null or v.market = p_market)
    and (p_category is null or e.categories @> array[p_category])
  group by 1
  order by 1
$$;

grant execute on function public.event_day_counts(text, timestamptz, timestamptz, text, text) to anon, authenticated;
