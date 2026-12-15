-- Collapse repeating events into one listing (user decision 2026-12-15).
--
-- Every occurrence of a repeating thing is its own events row (NYC Parks
-- lists Winter Lantern Festival 23 times, one page per date), so lists,
-- rails and map pins showed the same item over and over. This adds a
-- display-only series identity and a "next occurrence" flag:
--
--   series_key        's:<series_id>' for organizer series, else
--                     'v<venue_id>:<title minus numbers/dates>' — same
--                     venue + same title = same series. Deliberately NOT
--                     event_series_key()/event_title_stem() (20261213):
--                     those cut the title at ':' and key on the organizer,
--                     which would merge "Birding: Owls" with "Birding:
--                     Winter Birds", or an organizer's different events.
--   series_next       the series' next upcoming occurrence (earliest with
--                     start_time >= now; the earliest live one if none is
--                     upcoming). Lists without a time window show only these.
--   series_count      live occurrences in the series
--   series_last_start latest occurrence start ("through Jan 4")
--   series_weekdays   bitmask of local weekdays, bit 0 = Sunday ("Tue & Thu")
--
-- Kept fresh by refresh_event_series(): called from
-- refresh_venue_live_event_counts() (so pg_cron every 15 min, the runner tail
-- and refresh_event_display all pick it up) and by its own 5-min pg_cron job,
-- so the flag moves to the next date soon after an occurrence starts.
--
-- Also: venues.live_event_count now counts distinct series, so "· N more
-- here" / "N happening" count things, not dates.
--
-- nearby_events and search_events: body-only change (same signatures).
-- Without a time window (ends_before / p_ends_before null) they return only
-- series heads plus occurrences already in progress; the web app collapses
-- any remainder client-side (collapseSeries in @offmap/shared).
--
-- Apply BEFORE deploying the web app: packages/db selects the new columns.
-- Safe to re-run.

-- ── columns ────────────────────────────────────────────────────────────────

alter table public.events
  add column if not exists series_key        text,
  add column if not exists series_next       boolean  not null default true,
  add column if not exists series_count      smallint not null default 1,
  add column if not exists series_last_start timestamptz,
  add column if not exists series_weekdays   smallint;

comment on column public.events.series_key is
  'Display series identity: s:<series_id> or v<venue_id>:<normalized title>. Set by trigger events_set_series_key.';
comment on column public.events.series_next is
  'True on the next upcoming occurrence of its series. Refreshed by refresh_event_series().';

create index if not exists events_series_key_start_idx on public.events (series_key, start_time);

-- ── series title ───────────────────────────────────────────────────────────

-- Title with numbers, ordinals, punctuation and date words removed, full
-- length (no subtitle cut): "44th Annual Wreath Interpretations at the
-- Arsenal Gallery" → "annual wreath interpretations at the arsenal gallery".
create or replace function public.event_series_title(p_title text)
returns text
language sql
immutable
set search_path = public
as $$
  select nullif(trim(regexp_replace(
           regexp_replace(
             regexp_replace(
               regexp_replace(lower(coalesce(p_title, '')), '[0-9]+(st|nd|rd|th)?', ' ', 'g'),
               '[^a-z ]+', ' ', 'g'),
             '\m(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?|mon(day)?|tues?(day)?|wed(nesday)?|thu(rs?)?(day)?|fri(day)?|sat(urday)?|sun(day)?|tonight|weekly|monthly)\M',
             ' ', 'g'),
           '\s+', ' ', 'g')), '');
$$;

create or replace function public.event_series_key_for(p_series_id uuid, p_venue_id bigint, p_title text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_series_id is not null then 's:' || p_series_id::text
    when p_venue_id is null then null
    else 'v' || p_venue_id::text || ':' || coalesce(public.event_series_title(p_title), 'untitled')
  end;
$$;

-- ── trigger ────────────────────────────────────────────────────────────────

create or replace function public.events_set_series_key()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.series_key := public.event_series_key_for(new.series_id, new.venue_id, new.title);
  -- A new row is the head unless an earlier upcoming occurrence is already
  -- listed. (A new row that starts before the current head leaves both
  -- flagged until the next refresh; the client collapses the overlap.)
  if tg_op = 'INSERT' then
    new.series_next := not exists (
      select 1 from public.events x
      where x.series_key = new.series_key
        and x.can_display
        and x.start_time >= now()
        and x.start_time < new.start_time
    );
  end if;
  return new;
end;
$$;

drop trigger if exists events_set_series_key on public.events;
create trigger events_set_series_key
  before insert or update of title, venue_id, series_id on public.events
  for each row execute function public.events_set_series_key();

-- ── refresh ────────────────────────────────────────────────────────────────

-- "Live" = the nearby_events rule: not over yet (3h grace for an unknown end,
-- open-ended exhibitions never end). Only rows whose values change are
-- written. p_venue_id = null refreshes everything.
create or replace function public.refresh_event_series(p_venue_id bigint default null)
returns integer
language sql
security definer
set search_path = public
as $$
  with live as (
    select e.id, e.series_key, e.start_time,
           coalesce(nullif(e.timezone, ''), 'America/New_York') as tz
    from public.events e
    where e.can_display
      and e.series_key is not null
      and coalesce(
            e.end_time,
            case when e.event_kind = 'exhibition' then 'infinity'::timestamptz
                 else e.start_time + interval '3 hours' end
          ) >= now()
      and (p_venue_id is null or e.venue_id = p_venue_id)
  ),
  agg as (
    select series_key,
           least(count(*), 32767)::smallint as n,
           max(start_time) as last_start,
           bit_or(1 << extract(dow from (start_time at time zone tz))::int)::smallint as dows,
           -- next upcoming occurrence; the earliest live one if none is upcoming
           (array_agg(id order by (start_time < now()), start_time, id))[1] as head_id
    from live
    group by series_key
  ),
  target as (
    select l.id, (l.id = a.head_id) as nxt, a.n, a.last_start, a.dows
    from live l
    join agg a using (series_key)
  ),
  updated as (
    update public.events e
    set series_next       = t.nxt,
        series_count      = t.n,
        series_last_start = t.last_start,
        series_weekdays   = t.dows
    from target t
    where e.id = t.id
      and (e.series_next, e.series_count, e.series_last_start, e.series_weekdays)
          is distinct from (t.nxt, t.n, t.last_start, t.dows)
    returning e.id
  )
  select count(*)::integer from updated;
$$;

revoke all on function public.refresh_event_series(bigint) from public;
grant execute on function public.refresh_event_series(bigint) to service_role;

-- Same as 20261213000000_venue_series_evidence.sql, plus: refreshes event
-- series first, and counts distinct series rather than rows.
create or replace function public.refresh_venue_live_event_counts(p_venue_id bigint default null)
returns integer
language sql
security definer
set search_path = public
as $$
  select public.refresh_event_series(p_venue_id);

  with counts as (
    select e.venue_id, count(distinct coalesce(e.series_key, e.id::text))::integer as n
    from public.events e
    where e.can_display
      and coalesce(e.end_time, e.start_time + interval '3 hours') >= now()
      and (p_venue_id is null or e.venue_id = p_venue_id)
    group by e.venue_id
  ),
  targets as (
    select v.id, coalesce(c.n, 0) as n
    from public.venues v
    left join counts c on c.venue_id = v.id
    where p_venue_id is null or v.id = p_venue_id
  ),
  updated as (
    update public.venues v set live_event_count = t.n
    from targets t
    where v.id = t.id and v.live_event_count <> t.n
    returning v.id
  )
  select count(*)::integer from updated;
$$;

do $$ begin
  perform cron.unschedule('refresh-event-series');
exception when others then null;
end $$;

select cron.schedule(
  'refresh-event-series',
  '*/5 * * * *',
  $$ select public.refresh_event_series(); $$
);

-- ── nearby_events: 20261223 body + series heads when no window ─────────────

create or replace function public.nearby_events(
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
    and (ends_before is not null or e.series_next or e.start_time < now())
    and (include_on_view or e.event_kind <> 'exhibition' or e.start_time >= starts_after)
    and v.location is not null
    and st_dwithin(v.location, st_setsrid(st_makepoint(lng, lat), 4326)::geography, radius_meters)
  order by e.is_featured desc, e.sort_demoted, e.start_time;
$$;

-- ── search_events: 20261224 body + series heads when no window ─────────────

create or replace function public.search_events(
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
  with units as materialized (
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
    and (p_ends_before is not null or e.series_next or e.start_time < now())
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

-- ── backfill ───────────────────────────────────────────────────────────────

-- Direct column update: the trigger only fires on title/venue_id/series_id.
update public.events
set series_key = public.event_series_key_for(series_id, venue_id, title)
where series_key is distinct from public.event_series_key_for(series_id, venue_id, title);

do $$ begin
  perform public.refresh_venue_live_event_counts();
end $$;

-- Check after applying:
--   select title, series_count, series_next, series_last_start
--   from events where title ilike '%lantern festival%' order by start_time;
