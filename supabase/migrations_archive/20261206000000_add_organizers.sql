-- Organizer accounts: approved promoters / musicians / venue & business
-- owners who post and manage their own events, plus the first real
-- engagement tracking (views, link clicks, "going") so they can see how
-- those events do.
--
-- Adds:
--   * admins                    — who may approve organizers. No write
--                                 policies: add rows by hand in SQL.
--   * organizers                — public organizer profile, one per user.
--                                 status pending -> approved|rejected|suspended
--                                 is admin-only (organizers_guard trigger).
--   * organizer_applications    — private application answers (contact
--                                 details, proof links). Owner + admins only.
--   * events.organizer_id / going_count / cta_label
--   * event_going               — public "I'm going" (count denormalized to
--                                 events.going_count).
--   * event_interactions        — view/click log, one row per visitor per
--                                 event per kind per day. Written only via
--                                 track_event_interaction().
--   * organizer_event_stats / organizer_daily_stats — dashboard reads,
--                                 scoped to auth.uid()'s own events.
--   * admin_review_organizer    — approve / reject / suspend / verify.
--   * refresh_event_display     — targeted can_display recompute for one
--                                 event (the web app's organizer API calls
--                                 it after a create/edit).
--
-- Changes existing behavior:
--   * purge_past_events no longer deletes organizer-owned events; it marks
--     them 'expired' so their history and metrics survive.
--   * recompute_can_display hides events whose organizer isn't approved
--     (i.e. was suspended).
--   * recompute_venue_can_display lets a venue that hosts an organizer's
--     event through the "looks legit" gate without description/image/
--     website — an approved organizer vouching for it is that signal.
--
-- Why status lives here and not on profiles: profiles' update policy lets a
-- user update ANY column of their own row, and sign-up metadata is
-- client-controlled, so a role there would be self-assignable.
--
-- Apply BEFORE deploying the web app: packages/db/src/queries.ts selects
-- events.organizer_id/going_count/cta_label, and selecting a missing column
-- fails every event query.

-- ================================================================ admins ===

create table if not exists admins (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table admins enable row level security; -- no policies: SQL-only

create or replace function is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;
grant execute on function is_admin() to anon, authenticated;

-- True for the service role / postgres (ingestion, the web app's
-- service-role API routes, SQL Editor, and security-definer functions owned
-- by postgres) and for admins. Not security definer on purpose: current_user
-- must be the caller's role.
create or replace function is_privileged_writer()
returns boolean
language sql
stable
as $$
  select current_user in ('postgres', 'service_role', 'supabase_admin') or public.is_admin();
$$;

-- ============================================================ organizers ===

create table organizers (
  id               uuid primary key references profiles(id) on delete cascade,
  -- /organizer/<slug>; the reserved words are fixed routes under /organizer/.
  slug             text not null unique
                     check (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'
                            and slug not in ('apply', 'profile', 'events', 'new', 'edit', 'admin', 'dashboard', 'settings')),
  display_name     text not null check (char_length(btrim(display_name)) between 2 and 60),
  organizer_type   text not null check (organizer_type in (
                     'promoter_collective', 'musician_dj', 'venue_business',
                     'gallery_museum', 'nonprofit_community', 'brand', 'other')),
  bio              text check (bio is null or char_length(bio) <= 600),
  categories       text[] not null default '{}' check (categories <@ array[
                     'Music', 'Nightlife', 'Visual Arts & Museums', 'Arts & Crafts',
                     'Arts & Performance', 'Outdoors & Nature',
                     'Community & Culture', 'Talks & Education', 'Wellness', 'Fashion', 'Shopping'
                   ]::text[]),
  market           text not null default 'nyc',
  home_venue_id    bigint references venues(id) on delete set null,

  -- Socials. Instagram/TikTok are bare handles (no @); the rest full URLs.
  website_url      text,
  instagram_handle text check (instagram_handle is null or instagram_handle ~ '^[A-Za-z0-9._]{1,30}$'),
  tiktok_handle    text check (tiktok_handle is null or tiktok_handle ~ '^[A-Za-z0-9._]{1,30}$'),
  soundcloud_url   text,
  spotify_url      text,
  youtube_url      text,
  bandcamp_url     text,
  facebook_url     text,

  -- Customization. *_path are user-photos bucket paths.
  avatar_path      text,
  banner_path      text,
  accent_color     text check (accent_color is null or accent_color ~ '^#[0-9a-fA-F]{6}$'),

  status           text not null default 'pending'
                     check (status in ('pending', 'approved', 'rejected', 'suspended')),
  verified         boolean not null default false,
  submitted_at     timestamptz not null default now(),
  approved_at      timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index organizers_status_idx on organizers (status);

alter table organizers enable row level security;

create policy "Public read approved organizers" on organizers
  for select using (status = 'approved' or id = auth.uid() or is_admin());

create policy "Users create own organizer profile" on organizers
  for insert to authenticated with check (id = auth.uid());

create policy "Users update own organizer profile" on organizers
  for update to authenticated using (id = auth.uid() or is_admin()) with check (id = auth.uid() or is_admin());

-- Non-privileged writers can never set status/verified/approved_at, except
-- an owner moving their own 'rejected' application back to 'pending' to
-- resubmit it.
create or replace function organizers_guard()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  if is_privileged_writer() then
    if new.status = 'approved' and (tg_op = 'INSERT' or old.status is distinct from 'approved') then
      new.approved_at := now();
    end if;
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.status := 'pending';
    new.verified := false;
    new.approved_at := null;
    new.submitted_at := now();
    return new;
  end if;

  if new.status is distinct from old.status then
    if old.status = 'rejected' and new.status = 'pending' then
      new.submitted_at := now();
    else
      raise exception 'Only an admin can change an organizer''s status' using errcode = '42501';
    end if;
  end if;
  new.id := old.id;
  new.verified := old.verified;
  new.approved_at := old.approved_at;
  return new;
end;
$$;

create trigger organizers_guard
  before insert or update on organizers
  for each row execute function organizers_guard();

-- ================================================ organizer_applications ===

create table organizer_applications (
  organizer_id          uuid primary key references organizers(id) on delete cascade,
  contact_email         text not null check (contact_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  contact_phone         text,
  event_frequency       text check (event_frequency in ('one_off', 'monthly', 'few_per_month', 'weekly_plus')),
  typical_audience_size text check (typical_audience_size in ('under_50', '50_200', '200_1000', '1000_plus')),
  ticketing_platforms   text[] not null default '{}',
  past_event_links      text[] not null default '{}',
  venue_relationship    text check (venue_relationship is null or char_length(venue_relationship) <= 300),
  anything_else         text check (anything_else is null or char_length(anything_else) <= 1000),
  agreed_guidelines_at  timestamptz not null,
  review_note           text,
  reviewed_by           uuid references auth.users(id) on delete set null,
  reviewed_at           timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

alter table organizer_applications enable row level security;

create policy "Owner or admin reads organizer application" on organizer_applications
  for select using (organizer_id = auth.uid() or is_admin());

create policy "Users create own organizer application" on organizer_applications
  for insert to authenticated with check (organizer_id = auth.uid());

create policy "Users update own organizer application" on organizer_applications
  for update to authenticated using (organizer_id = auth.uid() or is_admin())
  with check (organizer_id = auth.uid() or is_admin());

create or replace function organizer_applications_guard()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  if is_privileged_writer() then return new; end if;
  if tg_op = 'INSERT' then
    new.review_note := null;
    new.reviewed_by := null;
    new.reviewed_at := null;
  else
    new.organizer_id := old.organizer_id;
    new.review_note := old.review_note;
    new.reviewed_by := old.reviewed_by;
    new.reviewed_at := old.reviewed_at;
  end if;
  return new;
end;
$$;

create trigger organizer_applications_guard
  before insert or update on organizer_applications
  for each row execute function organizer_applications_guard();

-- ================================================================ events ===

alter table events
  add column if not exists organizer_id uuid references organizers(id) on delete set null,
  add column if not exists going_count  integer not null default 0,
  add column if not exists cta_label    text check (cta_label is null or char_length(cta_label) between 2 and 24);

create index if not exists events_organizer_id_idx on events (organizer_id, venue_id)
  where organizer_id is not null;

-- ============================================================= event_going ===

create table event_going (
  user_id    uuid not null references auth.users(id) on delete cascade,
  event_id   bigint not null references events(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, event_id)
);
create index event_going_event_idx on event_going (event_id);

alter table event_going enable row level security;

create policy "Users manage own going" on event_going
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Recount rather than +/-1 so concurrent toggles can't drift the counter.
create or replace function recompute_going_count()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event_id bigint := coalesce(new.event_id, old.event_id);
begin
  update events
  set going_count = (select count(*) from event_going where event_id = v_event_id)
  where id = v_event_id;
  return null;
end;
$$;

create trigger event_going_recount
  after insert or delete on event_going
  for each row execute function recompute_going_count();

-- ===================================================== event_interactions ===

create table event_interactions (
  id          bigint generated always as identity primary key,
  event_id    bigint not null references events(id) on delete cascade,
  kind        text not null check (kind in ('view', 'link_click', 'directions_click', 'share', 'social_click')),
  user_id     uuid references auth.users(id) on delete set null,
  -- user id when signed in, else 'anon:<browser session id>'. Unique per
  -- event/kind/day below, so every count is "unique visitors per day".
  visitor_key text not null,
  ref         text check (ref is null or ref ~ '^[a-z0-9_-]{1,32}$'),
  day         date not null default ((now() at time zone 'America/New_York')::date),
  created_at  timestamptz not null default now()
);
create unique index event_interactions_dedupe_idx on event_interactions (event_id, kind, visitor_key, day);
create index event_interactions_event_day_idx on event_interactions (event_id, day);

alter table event_interactions enable row level security; -- no policies: RPC only

create or replace function track_event_interaction(
  p_event_id   bigint,
  p_kind       text,
  p_session_id text default null,
  p_ref        text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_organizer uuid;
begin
  if p_kind not in ('view', 'link_click', 'directions_click', 'share', 'social_click') then return; end if;
  if v_uid is null and (p_session_id is null or p_session_id !~ '^[A-Za-z0-9-]{8,64}$') then return; end if;

  select organizer_id into v_organizer from events where id = p_event_id;
  if not found then return; end if;
  -- An organizer checking their own page shouldn't inflate their numbers.
  if v_uid is not null and v_organizer = v_uid then return; end if;

  insert into event_interactions (event_id, kind, user_id, visitor_key, ref)
  values (
    p_event_id, p_kind, v_uid,
    coalesce(v_uid::text, 'anon:' || p_session_id),
    case when lower(p_ref) ~ '^[a-z0-9_-]{1,32}$' then lower(p_ref) end
  )
  on conflict do nothing;
end;
$$;
revoke all on function track_event_interaction(bigint, text, text, text) from public;
grant execute on function track_event_interaction(bigint, text, text, text) to anon, authenticated;

-- ======================================================= dashboard stats ===

-- One row per event the caller organizes (any status, past included), with
-- the event's own display fields so the dashboard needs no other query
-- (events/venues RLS would hide the caller's expired/canceled rows).
-- p_from/p_to bound the interaction/save/going windows; null = all time.
create or replace function organizer_event_stats(
  p_from timestamptz default null,
  p_to   timestamptz default null
)
returns table (
  event_id             bigint,
  title                text,
  start_time           timestamptz,
  end_time             timestamptz,
  review_status        text,
  can_display          boolean,
  venue_name           text,
  image_url            text,
  community_image_path text,
  source_name          text,
  views                bigint,
  unique_viewers       bigint,
  link_clicks          bigint,
  social_clicks        bigint,
  directions_clicks    bigint,
  shares               bigint,
  saves                bigint,
  going                bigint,
  been                 bigint,
  going_total          integer,
  rating_avg           numeric,
  rating_count         integer
)
language sql
stable
security definer
set search_path = public
as $$
  with mine as (
    select e.*, v.name as v_name
    from events e
    join venues v on v.id = e.venue_id
    where e.organizer_id = auth.uid()
  ),
  ix as (
    select i.event_id,
      count(*) filter (where i.kind = 'view')                         as views,
      count(distinct i.visitor_key) filter (where i.kind = 'view')    as unique_viewers,
      count(*) filter (where i.kind = 'link_click')                   as link_clicks,
      count(*) filter (where i.kind = 'social_click')                 as social_clicks,
      count(*) filter (where i.kind = 'directions_click')             as directions_clicks,
      count(*) filter (where i.kind = 'share')                        as shares
    from event_interactions i
    join mine m on m.id = i.event_id
    where (p_from is null or i.created_at >= p_from) and (p_to is null or i.created_at < p_to)
    group by i.event_id
  ),
  sv as (
    select s.event_id, count(*) as n from saved_events s join mine m on m.id = s.event_id
    where (p_from is null or s.created_at >= p_from) and (p_to is null or s.created_at < p_to)
    group by s.event_id
  ),
  gg as (
    select g.event_id, count(*) as n from event_going g join mine m on m.id = g.event_id
    where (p_from is null or g.created_at >= p_from) and (p_to is null or g.created_at < p_to)
    group by g.event_id
  ),
  bb as (
    select b.event_id, count(*) as n from been_events b join mine m on m.id = b.event_id
    where (p_from is null or b.created_at >= p_from) and (p_to is null or b.created_at < p_to)
    group by b.event_id
  )
  select
    m.id, m.title, m.start_time, m.end_time, m.review_status, m.can_display, m.v_name,
    m.image_url, m.community_image_path, m.source_name,
    coalesce(ix.views, 0), coalesce(ix.unique_viewers, 0), coalesce(ix.link_clicks, 0),
    coalesce(ix.social_clicks, 0), coalesce(ix.directions_clicks, 0), coalesce(ix.shares, 0),
    coalesce(sv.n, 0), coalesce(gg.n, 0), coalesce(bb.n, 0),
    m.going_count, m.rating_avg, m.rating_count
  from mine m
  left join ix on ix.event_id = m.id
  left join sv on sv.event_id = m.id
  left join gg on gg.event_id = m.id
  left join bb on bb.event_id = m.id
  order by m.start_time desc;
$$;
revoke all on function organizer_event_stats(timestamptz, timestamptz) from public;
grant execute on function organizer_event_stats(timestamptz, timestamptz) to authenticated;

-- Daily series across all of the caller's events, every day in range present
-- (zero-filled) so a chart needs no gap handling.
create or replace function organizer_daily_stats(p_from date, p_to date)
returns table (day date, views bigint, link_clicks bigint, saves bigint, going bigint)
language sql
stable
security definer
set search_path = public
as $$
  with mine as (select id from events where organizer_id = auth.uid()),
  days as (select generate_series(p_from, p_to, interval '1 day')::date as day),
  ix as (
    select i.day,
      count(*) filter (where i.kind = 'view')       as views,
      count(*) filter (where i.kind = 'link_click') as link_clicks
    from event_interactions i join mine m on m.id = i.event_id
    where i.day between p_from and p_to
    group by i.day
  ),
  sv as (
    select (s.created_at at time zone 'America/New_York')::date as day, count(*) as n
    from saved_events s join mine m on m.id = s.event_id
    where (s.created_at at time zone 'America/New_York')::date between p_from and p_to
    group by 1
  ),
  gg as (
    select (g.created_at at time zone 'America/New_York')::date as day, count(*) as n
    from event_going g join mine m on m.id = g.event_id
    where (g.created_at at time zone 'America/New_York')::date between p_from and p_to
    group by 1
  )
  select d.day, coalesce(ix.views, 0), coalesce(ix.link_clicks, 0), coalesce(sv.n, 0), coalesce(gg.n, 0)
  from days d
  left join ix on ix.day = d.day
  left join sv on sv.day = d.day
  left join gg on gg.day = d.day
  order by d.day;
$$;
revoke all on function organizer_daily_stats(date, date) from public;
grant execute on function organizer_daily_stats(date, date) to authenticated;

-- ============================================================ display gates ===

-- The venue gate from 20260830000000_add_venue_source_suspect_flag.sql,
-- factored out so the targeted refresh below can share it, plus one new
-- branch: a venue hosting a live organizer event passes the
-- description/image/website requirement (location + categories + address
-- are still required).
create or replace function venue_display_ok(v venues)
returns boolean
language sql
stable
as $$
  select
    v.location is not null
    and coalesce(array_length(v.categories, 1), 0) > 0
    and (
      v.is_permanent
      or (
        coalesce(trim(v.address_line), '') <> ''
        and coalesce(trim(v.city), '') <> ''
        and (
          coalesce(trim(v.description), '') <> ''
          or coalesce(trim(v.image_url), '') <> ''
          or coalesce(trim(v.website_url), '') <> ''
          or exists (
            select 1 from events e
            where e.venue_id = v.id
              and e.organizer_id is not null
              and e.review_status in ('candidate', 'approved')
          )
        )
      )
    )
    and not v.is_source_suspect
    and not (
      v.geocode_provider = 'OpenStreetMap'
      and cardinality(v.categories) = 1
      and v.categories && array['Arts & Crafts', 'Shopping']::text[]
      and coalesce(array_length(v.sub_categories, 1), 0) = 0
    );
$$;

create or replace function recompute_venue_can_display()
returns integer
language sql
as $$
  with updated as (
    update venues v set can_display = venue_display_ok(v)
    where true
    returning v.id
  )
  select count(*)::integer from updated;
$$;

-- Same as 20260801000000_add_venue_can_display.sql plus: an organizer event
-- shows only while its organizer is approved.
create or replace function recompute_can_display()
returns integer
language sql
as $$
  with updated as (
    update events e set can_display = (
      v.can_display
      and v.location is not null
      and e.start_time is not null
      and e.review_status in ('candidate', 'approved')
      and (e.organizer_id is null
           or exists (select 1 from organizers o where o.id = e.organizer_id and o.status = 'approved'))
    )
    from venues v
    where v.id = e.venue_id
    returning e.id
  )
  select count(*)::integer from updated;
$$;

-- One event (and its venue) instead of the whole table.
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

  update events e set can_display = (
      v.can_display
      and v.location is not null
      and e.start_time is not null
      and e.review_status in ('candidate', 'approved')
      and (e.organizer_id is null
           or exists (select 1 from organizers o where o.id = e.organizer_id and o.status = 'approved'))
    )
  from venues v
  where v.id = e.venue_id and e.id = p_event_id
  returning e.can_display into v_ok;

  return coalesce(v_ok, false);
end;
$$;
revoke all on function refresh_event_display(bigint) from public;
grant execute on function refresh_event_display(bigint) to service_role;

-- ====================================================== purge_past_events ===

-- Same as 20261014000000_fix_purge_past_events_end_time.sql for scraped
-- events. Organizer events are kept and marked 'expired' (which hides them:
-- recompute_can_display only shows candidate/approved) so the organizer's
-- dashboard keeps their history and metrics. Returns the number deleted, as
-- before.
create or replace function purge_past_events()
returns integer
language plpgsql
as $$
declare
  v_deleted integer;
begin
  update events
  set review_status = 'expired', can_display = false
  where organizer_id is not null
    and review_status in ('candidate', 'approved')
    and coalesce(end_time, start_time) < now();

  with deleted as (
    delete from events
    where organizer_id is null and coalesce(end_time, start_time) < now()
    returning id
  )
  select count(*)::integer into v_deleted from deleted;

  return v_deleted;
end;
$$;

-- ================================================================ admin ===

create or replace function admin_review_organizer(
  p_organizer_id uuid,
  p_status       text,
  p_note         text default null,
  p_verified     boolean default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not is_admin() then
    raise exception 'Admins only' using errcode = '42501';
  end if;
  if p_status not in ('pending', 'approved', 'rejected', 'suspended') then
    raise exception 'Unknown status %', p_status;
  end if;

  update organizers
  set status = p_status,
      verified = coalesce(p_verified, verified)
  where id = p_organizer_id;
  if not found then
    raise exception 'No organizer %', p_organizer_id;
  end if;

  update organizer_applications
  set review_note = p_note, reviewed_by = auth.uid(), reviewed_at = now()
  where organizer_id = p_organizer_id;

  -- Suspending hides this organizer's events right away; re-approving
  -- brings back the ones that are still otherwise displayable.
  update events e set can_display = (
      v.can_display
      and v.location is not null
      and e.start_time is not null
      and e.review_status in ('candidate', 'approved')
      and p_status = 'approved'
    )
  from venues v
  where v.id = e.venue_id and e.organizer_id = p_organizer_id;
end;
$$;
revoke all on function admin_review_organizer(uuid, text, text, boolean) from public;
grant execute on function admin_review_organizer(uuid, text, text, boolean) to authenticated;
