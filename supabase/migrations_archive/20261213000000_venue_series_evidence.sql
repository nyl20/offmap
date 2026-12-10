-- Venue roles, part 2: event-series evidence + live event counts.
--
-- Run AFTER 20261212000000_add_venue_host_only.sql, and BEFORE the web
-- deploy that selects venues.live_event_count / venues.is_host_only.
--
-- 20261212000000 split "a location whose events may display"
-- (is_permanent) from "a destination worth listing as a place"
-- (not is_host_only), with a name rule for libraries, rec centers, rooms
-- and so on. This migration adds the second half: deciding host-only from
-- what a venue actually hosts, not just its name.
--
-- Problem: recompute_venue_permanence promotes a venue once it has hosted
-- 2 events (or 1 with a recurrence_rule). Promotion is right for display
-- (events at that venue keep showing, and the row isn't purged), but before
-- is_host_only it also made the venue a Place. A café hosting a monthly
-- book club became a green "Talks & Education" place after the second
-- meeting — the case 20261007000000_remove_food_drink_category.sql says
-- should be found through the book club, not the café.
--
-- Rule added here: a venue that reached is_permanent through event evidence
-- is a Place only once it has hosted VARIED programming:
--   >= 3 distinct event series, or
--   >= 2 distinct exhibitions (galleries only reach our data through
--   exhibition events), or
--   an approved 'venue_business' organizer has claimed it (home_venue_id).
-- Until then it is host-only: its events display normally, it has no
-- standalone pin.
--
-- Venues already permanent before this migration are marked
-- permanence_source = 'legacy'. Purged event history can't be rebuilt, so
-- the evidence rule never flips them automatically — they go through
-- pipelines/audit-venue-permanence.js for review instead.
--
-- Also adds venues.live_event_count (displayable events on now or upcoming)
-- so event cards, pins and place cards can tell whether a venue has other
-- things going on without an extra query.

-- ============================================================== columns ===

alter table venues
  add column if not exists permanence_source       text,
  add column if not exists distinct_series_count   integer not null default 0,
  add column if not exists exhibition_series_count integer not null default 0,
  add column if not exists last_event_at           timestamptz,
  add column if not exists live_event_count        integer not null default 0;

alter table venues drop constraint if exists venues_permanence_source_check;
alter table venues add constraint venues_permanence_source_check
  check (permanence_source is null
         or permanence_source in ('curated', 'venue_scraper', 'legacy', 'evidence', 'organizer'));

comment on column venues.permanence_source is
  'Why is_permanent is set: curated seed, venue-only scraper, legacy (promoted before 20261213000000, reviewed by audit only), evidence (recompute_venue_permanence), or organizer claim.';
comment on column venues.distinct_series_count is
  'Sticky count of distinct event series ever held here (rows in venue_event_series). Survives purge_past_events.';
comment on column venues.exhibition_series_count is
  'Sticky count of distinct exhibitions ever held here.';
comment on column venues.live_event_count is
  'Displayable events here that are on now or upcoming. Refreshed by refresh_venue_live_event_counts() (pg_cron every 15 min, runner tail, refresh_event_display).';

create index if not exists idx_venues_live_event_count on venues (live_event_count) where live_event_count > 0;
create index if not exists idx_organizers_home_venue_id on organizers (home_venue_id) where home_venue_id is not null;

-- ------------------------------------------------- permanence_source backfill
-- Curated seed rows (20260626110000) kept geocode_provider='curated' only
-- when newly inserted; matched rows kept their old provider, so the seed's
-- name patterns are checked too.
update venues set permanence_source = 'curated'
where is_permanent
  and permanence_source is null
  and (
    geocode_provider = 'curated'
    or name ~* '(metropolitan museum of art|museum of modern art|brooklyn museum|american museum of natural history|guggenheim|whitney museum|brooklyn botanic garden|new york botanical garden|central park|prospect park|bryant park|high line)'
  );

update venues set permanence_source = 'venue_scraper'
where is_permanent and permanence_source is null and geocode_provider = 'OpenStreetMap';

update venues set permanence_source = 'legacy'
where is_permanent and permanence_source is null;

-- ======================================================= series tracking ===

-- Collapses a title to the part that stays the same across occurrences of
-- one series: "Silent Book Club: December — The Bee Sting" and "Silent Book
-- Club - Jan 9" both become "silent book club". Exhibitions keep their full
-- title (each show is its own series; "Exhibition: Jane Doe" must not
-- collapse to "exhibition"). Postgres ARE: \m / \M are word boundaries.
create or replace function event_title_stem(p_title text, p_is_exhibition boolean default false)
returns text
language sql
immutable
set search_path = public
as $$
  with base as (
    select lower(coalesce(p_title, '')) as s
  ),
  cut as (
    select case
             when p_is_exhibition then s
             when length(trim(left_part)) >= 4 then left_part
             else s
           end as s
    from (
      select s,
             regexp_replace(
               s,
               '\s*(:|\||\s[-–—]\s|\s(w/|with|feat\.?|ft\.?|featuring|presents|hosted by)\s).*$',
               ''
             ) as left_part
      from base
    ) x
  ),
  cleaned as (
    select trim(regexp_replace(
             regexp_replace(
               regexp_replace(
                 regexp_replace(s, '[0-9]+(st|nd|rd|th)?', ' ', 'g'),
                 '[^a-z ]+', ' ', 'g'),
               '\m(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?|mon(day)?|tues?(day)?|wed(nesday)?|thu(rs?)?(day)?|fri(day)?|sat(urday)?|sun(day)?|tonight|weekly|monthly|edition|vol|volume|part|session|the|a|an|of|at)\M',
               ' ', 'g'),
             '\s+', ' ', 'g')) as s
    from cut
  )
  select coalesce(
    nullif(array_to_string(
      (regexp_split_to_array(s, ' '))[1:case when p_is_exhibition then 8 else 4 end], ' '), ''),
    'untitled')
  from cleaned;
$$;

-- Identity of the series an event belongs to, in order of preference:
-- organizer series id > organizer (unless the organizer IS the venue's
-- business — then each of their programs counts separately) > title stem.
create or replace function event_series_key(e events)
returns text
language sql
stable
set search_path = public
as $$
  select case
    when e.series_id is not null then 'series:' || e.series_id::text
    when e.organizer_id is not null and exists (
      select 1 from organizers o
      where o.id = e.organizer_id and o.organizer_type <> 'venue_business'
    ) then 'org:' || e.organizer_id::text
    else (case when e.event_kind = 'exhibition' then 'exh:' else 'title:' end)
         || event_title_stem(e.title, e.event_kind = 'exhibition')
  end;
$$;

create table if not exists venue_event_series (
  venue_id      bigint not null references venues(id) on delete cascade,
  series_key    text   not null,
  is_exhibition boolean not null default false,
  first_start   timestamptz,
  last_start    timestamptz,
  occurrences   integer not null default 1,
  primary key (venue_id, series_key)
);
alter table venue_event_series enable row level security; -- service_role / definer functions only

comment on table venue_event_series is
  'Sticky per-venue record of every distinct event series ever held there. Not purged with events; merged by merge_venue_into. Feeds distinct_series_count / exhibition_series_count.';

create or replace function refresh_venue_series_counts(p_venue_id bigint)
returns void
language sql
security definer
set search_path = public
as $$
  update venues v set
    distinct_series_count   = s.n,
    exhibition_series_count = s.n_exh
  from (
    select count(*)::integer as n,
           count(*) filter (where is_exhibition)::integer as n_exh
    from venue_event_series where venue_id = p_venue_id
  ) s
  where v.id = p_venue_id;
$$;
revoke all on function refresh_venue_series_counts(bigint) from public;
grant execute on function refresh_venue_series_counts(bigint) to service_role;

-- Same trigger as 20261006000000, plus the series row and last_event_at.
-- security definer: an organizer inserting through the web client must
-- still record evidence on the venue (venues / venue_event_series aren't
-- writable by authenticated users under RLS, so the old trigger's update
-- silently matched 0 rows for them).
create or replace function bump_venue_event_stats()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into venue_event_series (venue_id, series_key, is_exhibition, first_start, last_start, occurrences)
  values (new.venue_id, event_series_key(new), new.event_kind = 'exhibition', new.start_time, new.start_time, 1)
  on conflict (venue_id, series_key) do update set
    occurrences   = venue_event_series.occurrences + 1,
    is_exhibition = venue_event_series.is_exhibition or excluded.is_exhibition,
    first_start   = least(venue_event_series.first_start, excluded.first_start),
    last_start    = greatest(venue_event_series.last_start, excluded.last_start);

  update venues set
    lifetime_event_count = lifetime_event_count + 1,
    had_recurring_event  = had_recurring_event or (new.recurrence_rule is not null),
    last_event_at        = greatest(last_event_at, coalesce(new.end_time, new.start_time))
  where id = new.venue_id;

  perform refresh_venue_series_counts(new.venue_id);
  return new;
end;
$$;

-- --------------------------------------------------------- series backfill
-- Only events still in the table; purged history is gone (hence 'legacy').
insert into venue_event_series (venue_id, series_key, is_exhibition, first_start, last_start, occurrences)
select e.venue_id,
       event_series_key(e),
       bool_or(e.event_kind = 'exhibition'),
       min(e.start_time),
       max(e.start_time),
       count(*)::integer
from events e
where e.venue_id is not null
group by e.venue_id, event_series_key(e)
on conflict (venue_id, series_key) do nothing;

update venues v set
  distinct_series_count   = s.n,
  exhibition_series_count = s.n_exh
from (
  select venue_id,
         count(*)::integer as n,
         count(*) filter (where is_exhibition)::integer as n_exh
  from venue_event_series
  group by venue_id
) s
where v.id = s.venue_id;

update venues v set last_event_at = s.last_at
from (
  select venue_id, max(coalesce(end_time, start_time)) as last_at
  from events group by venue_id
) s
where v.id = s.venue_id and v.last_event_at is null;

-- ======================================================== role decisions ===

-- Is this venue a destination by what it hosts? Only meaningful for
-- evidence/organizer-sourced venues; the others are decided elsewhere.
create or replace function venue_has_varied_programming(
  v venues,
  p_min_series            integer default 3,
  p_min_exhibition_series integer default 2
)
returns boolean
language sql
stable
set search_path = public
as $$
  select v.distinct_series_count >= p_min_series
      or v.exhibition_series_count >= p_min_exhibition_series
      or exists (
        select 1 from organizers o
        where o.home_venue_id = v.id
          and o.organizer_type = 'venue_business'
          and o.status = 'approved'
      );
$$;

-- What is_host_only should be for an unlocked venue: the 20261212000000 name
-- rule, OR an evidence-promoted venue that hasn't shown varied programming.
-- Legacy / curated / venue-scraper venues are only subject to the name rule.
create or replace function venue_host_only_target(v venues)
returns boolean
language sql
stable
set search_path = public
as $$
  select venue_host_only_name_match(v.name)
      or (v.permanence_source = 'evidence' and not venue_has_varied_programming(v));
$$;

-- Same signature, return shape and dry-run behaviour as 20261212000000 —
-- only the target changes from the name rule alone to venue_host_only_target.
create or replace function recompute_venue_host_only(p_dry_run boolean default true)
returns table (id bigint, name text, is_permanent boolean, can_display boolean, was_host_only boolean, now_host_only boolean)
language plpgsql
set search_path = public
as $$
begin
  if p_dry_run then
    return query
      select v.id, v.name, v.is_permanent, v.can_display, v.is_host_only, not v.is_host_only
      from venues v
      where not v.host_only_locked
        and v.is_host_only is distinct from venue_host_only_target(v)
      order by v.name, v.id;
  else
    return query
      with changed as (
        update venues v set is_host_only = not v.is_host_only
        where not v.host_only_locked
          and v.is_host_only is distinct from venue_host_only_target(v)
        returning v.id, v.name, v.is_permanent, v.can_display, v.is_host_only
      )
      select c.id, c.name, c.is_permanent, c.can_display, not c.is_host_only, c.is_host_only
      from changed c
      order by c.name, c.id;
  end if;
end;
$$;

-- Same rule as 20261212000000 (lifetime_event_count / recurrence still
-- grant is_permanent, which only governs display + purge now), plus:
-- records permanence_source = 'evidence' on promotion, and promotes a venue
-- an approved venue-business organizer has claimed as 'organizer'.
create or replace function recompute_venue_permanence(p_threshold integer default 2)
returns integer
language plpgsql
set search_path = public
as $$
declare
  v_organizer integer;
  v_evidence  integer;
begin
  update venues v set is_permanent = true, permanence_source = 'organizer'
  where not v.is_permanent
    and not v.is_source_suspect
    and exists (
      select 1 from organizers o
      where o.home_venue_id = v.id
        and o.organizer_type = 'venue_business'
        and o.status = 'approved'
    );
  get diagnostics v_organizer = row_count;

  update venues v set is_permanent = true, permanence_source = 'evidence'
  where not v.is_permanent
    and not v.is_source_suspect
    and not (v.neighborhood is not null and lower(trim(v.name)) = lower(trim(v.neighborhood)))
    and (v.lifetime_event_count >= p_threshold or v.had_recurring_event);
  get diagnostics v_evidence = row_count;

  return v_organizer + v_evidence;
end;
$$;

revoke execute on function recompute_venue_permanence(integer) from public;
grant execute on function recompute_venue_permanence(integer) to service_role;

-- ================================================================= merge ===

create or replace function permanence_source_rank(p_source text)
returns integer
language sql
immutable
as $$
  select case p_source
    when 'curated' then 5 when 'venue_scraper' then 4 when 'organizer' then 3
    when 'legacy' then 2 when 'evidence' then 1 else 0 end;
$$;

-- Identical to 20261212000000_add_venue_host_only.sql plus: folds
-- venue_event_series, the new counters, and permanence_source.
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
                               else coalesce((select array_agg(distinct c) from unnest(w.categories || l.categories) c), '{}') end,
    sub_categories         = case
                               when w.categories_locked then w.sub_categories
                               when l.categories_locked then l.sub_categories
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

-- ================================================================= purge ===

-- Same as 20261124000000, plus: never delete a venue users have engaged
-- with or an organizer has claimed. saved_venues / been_venues / reviews /
-- venue_event_photos all cascade on venue delete.
create or replace function purge_orphaned_temporary_venues()
returns integer
language sql
as $$
  with deleted as (
    delete from venues v
    where not v.is_permanent
      and (v.lifetime_event_count = 0 or v.is_source_suspect)
      and not exists (select 1 from events e where e.venue_id = v.id)
      and not exists (select 1 from saved_venues s where s.venue_id = v.id)
      and not exists (select 1 from been_venues b where b.venue_id = v.id)
      and not exists (select 1 from reviews r where r.venue_id = v.id)
      and not exists (select 1 from venue_event_photos p where p.venue_id = v.id)
      and not exists (select 1 from organizers o where o.home_venue_id = v.id)
    returning v.id
  )
  select count(*)::integer from deleted;
$$;

-- ====================================================== live event count ===

-- "Live" = displayable and not over yet: exhibitions on view, events in
-- progress (3h grace when end_time is unknown), and everything upcoming.
-- p_venue_id = null refreshes every venue.
create or replace function refresh_venue_live_event_counts(p_venue_id bigint default null)
returns integer
language sql
security definer
set search_path = public
as $$
  with counts as (
    select e.venue_id, count(*)::integer as n
    from events e
    where e.can_display
      and coalesce(e.end_time, e.start_time + interval '3 hours') >= now()
      and (p_venue_id is null or e.venue_id = p_venue_id)
    group by e.venue_id
  ),
  targets as (
    select v.id, coalesce(c.n, 0) as n
    from venues v
    left join counts c on c.venue_id = v.id
    where p_venue_id is null or v.id = p_venue_id
  ),
  updated as (
    update venues v set live_event_count = t.n
    from targets t
    where v.id = t.id and v.live_event_count <> t.n
    returning v.id
  )
  select count(*)::integer from updated;
$$;

revoke all on function refresh_venue_live_event_counts(bigint) from public;
grant execute on function refresh_venue_live_event_counts(bigint) to service_role;

select cron.schedule(
  'refresh-venue-live-event-counts',
  '*/15 * * * *',
  $$ select refresh_venue_live_event_counts(); $$
);

-- Same as 20261207000000_organizer_extras.sql plus the venue's live count,
-- so an organizer's newly published event shows "N more here" immediately.
create or replace function refresh_event_display(p_event_id bigint)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_venue_id bigint;
  v_ok boolean;
begin
  select venue_id into v_venue_id from events where id = p_event_id;
  if v_venue_id is null then return false; end if;

  update venues v set can_display = venue_display_ok(v) where v.id = v_venue_id;

  update events e set can_display = event_display_ok(e, v)
  from venues v
  where v.id = e.venue_id and e.id = p_event_id
  returning e.can_display into v_ok;

  perform refresh_venue_live_event_counts(v_venue_id);

  return coalesce(v_ok, false);
end;
$$;

-- ============================================================== backfill ===

do $$ begin
  perform refresh_venue_live_event_counts();
end $$;

-- After applying, preview what the evidence rule changes (only venues
-- promoted from now on are affected — existing rows are 'legacy'):
--   select * from recompute_venue_host_only(true);
-- and review legacy evidence venues with:
--   npm run audit-venue-permanence
