-- Organizer extras, on top of 20261206000000_add_organizers.sql:
--
--   1. Custom map pins        organizers.map_pin_style / map_pin_emoji
--   2. Traffic sources        organizer_ref_stats() over event_interactions.ref
--   3. Story card             (web only, no schema)
--   4. Follow + notifications organizer_follows, organizers.follower_count,
--                             notifications (+ triggers that write them)
--   5. Musician extras        organizers.show_music_player, event_cohosts
--   6. Scheduled drops        events.publish_at, release_scheduled_drops()
--                             on pg_cron every 5 min, organizer_upcoming_drops()
--   7. Recurring series       events.series_id
--   8. Pinned event + photos  organizers.pinned_event_id, organizer_photo_wall()
--   9. Weekly digest          organizers.weekly_digest / last_digest_sent_at,
--                             organizer_digest_stats() (service role only)
--
-- Also folds the "is this event displayable" rule into one function,
-- event_display_ok(), now that drops add a fourth condition. Every place
-- that set events.can_display (recompute_can_display, refresh_event_display,
-- admin_review_organizer) uses it.
--
-- Apply BEFORE deploying the web app (queries select the new columns).

-- ============================================================ organizers ===

alter table organizers
  add column if not exists map_pin_style text not null default 'default'
    check (map_pin_style in ('default', 'emoji', 'logo')),
  add column if not exists map_pin_emoji text
    check (map_pin_emoji is null or char_length(map_pin_emoji) between 1 and 16),
  add column if not exists show_music_player boolean not null default true,
  add column if not exists pinned_event_id bigint references events(id) on delete set null,
  add column if not exists follower_count integer not null default 0,
  add column if not exists weekly_digest boolean not null default true,
  add column if not exists last_digest_sent_at timestamptz;

-- Same rules as before, plus: follower_count / last_digest_sent_at are
-- system-maintained, and a pinned event must be one of the organizer's own.
create or replace function organizers_guard()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();

  if new.pinned_event_id is not null and not exists (
    select 1 from events where id = new.pinned_event_id and organizer_id = new.id
  ) then
    raise exception 'You can only pin your own events' using errcode = '42501';
  end if;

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
    new.follower_count := 0;
    new.last_digest_sent_at := null;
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
  new.follower_count := old.follower_count;
  new.last_digest_sent_at := old.last_digest_sent_at;
  return new;
end;
$$;

-- ================================================================ events ===

alter table events
  add column if not exists publish_at timestamptz,
  add column if not exists series_id uuid,
  add column if not exists followers_notified_at timestamptz;

-- Events already live count as announced, so the follower trigger below
-- doesn't fire for them on the next recompute.
update events set followers_notified_at = now()
where organizer_id is not null and can_display and followers_notified_at is null;

create index if not exists events_publish_at_idx on events (publish_at) where publish_at is not null;
create index if not exists events_series_id_idx on events (series_id) where series_id is not null;

-- ======================================================== display rule ===

create or replace function event_display_ok(e events, v venues)
returns boolean
language sql
stable
as $$
  select
    coalesce(v.can_display, false)
    and v.location is not null
    and e.start_time is not null
    and e.review_status in ('candidate', 'approved')
    and (e.publish_at is null or e.publish_at <= now())
    and (e.organizer_id is null
         or exists (select 1 from organizers o where o.id = e.organizer_id and o.status = 'approved'));
$$;

create or replace function recompute_can_display()
returns integer
language sql
as $$
  with updated as (
    update events e set can_display = event_display_ok(e, v)
    from venues v
    where v.id = e.venue_id
    returning e.id
  )
  select count(*)::integer from updated;
$$;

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

  return coalesce(v_ok, false);
end;
$$;

-- =========================================================== notifications ===

create table if not exists notifications (
  id           bigint generated always as identity primary key,
  user_id      uuid not null references auth.users(id) on delete cascade,
  kind         text not null check (kind in ('new_event', 'cohost_invite', 'organizer_approved', 'organizer_rejected', 'organizer_suspended')),
  organizer_id uuid references organizers(id) on delete cascade,
  event_id     bigint references events(id) on delete cascade,
  body         text,
  read_at      timestamptz,
  created_at   timestamptz not null default now()
);
create index if not exists notifications_user_idx on notifications (user_id, created_at desc);

alter table notifications enable row level security;

create policy "Users read own notifications" on notifications
  for select to authenticated using (user_id = auth.uid());
create policy "Users mark own notifications read" on notifications
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "Users delete own notifications" on notifications
  for delete to authenticated using (user_id = auth.uid());

-- Owners may only flip read_at.
create or replace function notifications_guard()
returns trigger
language plpgsql
as $$
begin
  if is_privileged_writer() then return new; end if;
  new.id := old.id;
  new.user_id := old.user_id;
  new.kind := old.kind;
  new.organizer_id := old.organizer_id;
  new.event_id := old.event_id;
  new.body := old.body;
  new.created_at := old.created_at;
  return new;
end;
$$;

create trigger notifications_guard
  before update on notifications
  for each row execute function notifications_guard();

-- ============================================================== follows ===

create table if not exists organizer_follows (
  user_id      uuid not null references auth.users(id) on delete cascade,
  organizer_id uuid not null references organizers(id) on delete cascade,
  created_at   timestamptz not null default now(),
  primary key (user_id, organizer_id)
);
create index if not exists organizer_follows_organizer_idx on organizer_follows (organizer_id);

alter table organizer_follows enable row level security;

create policy "Users manage own follows" on organizer_follows
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

create or replace function recompute_follower_count()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := coalesce(new.organizer_id, old.organizer_id);
begin
  update organizers
  set follower_count = (select count(*) from organizer_follows where organizer_id = v_id)
  where id = v_id;
  return null;
end;
$$;

create trigger organizer_follows_recount
  after insert or delete on organizer_follows
  for each row execute function recompute_follower_count();

-- When an organizer event first becomes visible (posted, released from a
-- scheduled drop, or claimed), tell that organizer's followers — once.
-- Only on UPDATE OF can_display: the organizer API always inserts hidden
-- and then calls refresh_event_display, and a BEFORE INSERT notification
-- couldn't reference the not-yet-inserted event row.
create or replace function notify_followers_of_event()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- A repeating series notifies once (for whichever occurrence goes live
  -- first), not once per date.
  if new.series_id is not null and exists (
    select 1 from events
    where series_id = new.series_id and id <> new.id and followers_notified_at is not null
  ) then
    new.followers_notified_at := now();
    return new;
  end if;

  if coalesce(new.end_time, new.start_time) > now() then
    insert into notifications (user_id, kind, organizer_id, event_id)
    select f.user_id, 'new_event', new.organizer_id, new.id
    from organizer_follows f
    where f.organizer_id = new.organizer_id;
  end if;
  new.followers_notified_at := now();
  return new;
end;
$$;

create trigger events_notify_followers
  before update of can_display on events
  for each row
  when (new.can_display and new.organizer_id is not null and new.followers_notified_at is null)
  execute function notify_followers_of_event();

-- =============================================================== co-hosts ===

create table if not exists event_cohosts (
  event_id     bigint not null references events(id) on delete cascade,
  organizer_id uuid not null references organizers(id) on delete cascade,
  status       text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  created_at   timestamptz not null default now(),
  responded_at timestamptz,
  primary key (event_id, organizer_id)
);
create index if not exists event_cohosts_organizer_idx on event_cohosts (organizer_id, status);

create or replace function owns_event(p_event_id bigint)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from events where id = p_event_id and organizer_id = auth.uid());
$$;
grant execute on function owns_event(bigint) to anon, authenticated;

alter table event_cohosts enable row level security;

-- Accepted co-hosts are public; pending/declined only to the two parties.
-- Inserts/deletes go through the organizer events API (service role).
create policy "Read co-hosts" on event_cohosts
  for select using (status = 'accepted' or organizer_id = auth.uid() or owns_event(event_id));
create policy "Co-host responds to invite" on event_cohosts
  for update to authenticated using (organizer_id = auth.uid()) with check (organizer_id = auth.uid());

create or replace function event_cohosts_guard()
returns trigger
language plpgsql
as $$
begin
  if is_privileged_writer() then return new; end if;
  if new.status not in ('accepted', 'declined') then
    raise exception 'Invalid response' using errcode = '42501';
  end if;
  new.event_id := old.event_id;
  new.organizer_id := old.organizer_id;
  new.created_at := old.created_at;
  new.responded_at := now();
  return new;
end;
$$;

create trigger event_cohosts_guard
  before update on event_cohosts
  for each row execute function event_cohosts_guard();

create or replace function notify_cohost_invite()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into notifications (user_id, kind, organizer_id, event_id)
  select new.organizer_id, 'cohost_invite', e.organizer_id, new.event_id
  from events e where e.id = new.event_id;
  return null;
end;
$$;

create trigger event_cohosts_notify
  after insert on event_cohosts
  for each row execute function notify_cohost_invite();

-- Pending invites addressed to the caller, with the event's details
-- (which the events RLS may hide, e.g. a scheduled drop).
create or replace function my_cohost_invites()
returns table (event_id bigint, title text, start_time timestamptz, host_name text, host_slug text, status text)
language sql
stable
security definer
set search_path = public
as $$
  select c.event_id, e.title, e.start_time, o.display_name, o.slug, c.status
  from event_cohosts c
  join events e on e.id = c.event_id
  join organizers o on o.id = e.organizer_id
  where c.organizer_id = auth.uid()
    and coalesce(e.end_time, e.start_time) > now()
    and e.review_status in ('candidate', 'approved')
  order by e.start_time;
$$;
revoke all on function my_cohost_invites() from public;
grant execute on function my_cohost_invites() to authenticated;

-- ================================================================== drops ===

create or replace function release_scheduled_drops()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  update events e set can_display = event_display_ok(e, v)
  from venues v
  where v.id = e.venue_id
    and e.organizer_id is not null
    and e.publish_at is not null
    and e.publish_at <= now()
    and not e.can_display
    and e.review_status in ('candidate', 'approved');
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function release_scheduled_drops() from public;
grant execute on function release_scheduled_drops() to service_role;

select cron.schedule(
  'release-scheduled-drops',
  '*/5 * * * *',
  $$ select release_scheduled_drops(); $$
);

-- Public teaser for an organizer page: drops not yet released.
create or replace function organizer_upcoming_drops(p_organizer_id uuid)
returns table (event_id bigint, title text, publish_at timestamptz, start_time timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select e.id, e.title, e.publish_at, e.start_time
  from events e
  join organizers o on o.id = e.organizer_id
  where e.organizer_id = p_organizer_id
    and o.status = 'approved'
    and e.publish_at > now()
    and e.review_status in ('candidate', 'approved')
  order by e.publish_at
  limit 5;
$$;
grant execute on function organizer_upcoming_drops(uuid) to anon, authenticated;

-- ============================================================ photo wall ===

create or replace function organizer_photo_wall(p_organizer_id uuid, p_limit integer default 24)
returns table (photo_id bigint, storage_path text, width integer, height integer,
               event_id bigint, event_title text, event_visible boolean, created_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, p.storage_path, p.width, p.height, e.id, e.title, e.can_display, p.created_at
  from venue_event_photos p
  join events e on e.id = p.event_id
  join organizers o on o.id = e.organizer_id
  where e.organizer_id = p_organizer_id
    and o.status = 'approved'
    and not p.is_hidden
  order by p.created_at desc
  limit least(greatest(p_limit, 1), 60);
$$;
grant execute on function organizer_photo_wall(uuid, integer) to anon, authenticated;

-- ======================================================== traffic sources ===

create or replace function organizer_ref_stats(p_from timestamptz default null, p_to timestamptz default null)
returns table (ref text, views bigint, link_clicks bigint)
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(i.ref, 'direct') as ref,
         count(*) filter (where i.kind = 'view'),
         count(*) filter (where i.kind = 'link_click')
  from event_interactions i
  join events e on e.id = i.event_id
  where e.organizer_id = auth.uid()
    and (p_from is null or i.created_at >= p_from)
    and (p_to is null or i.created_at < p_to)
  group by 1
  order by 2 desc, 3 desc;
$$;
revoke all on function organizer_ref_stats(timestamptz, timestamptz) from public;
grant execute on function organizer_ref_stats(timestamptz, timestamptz) to authenticated;

-- ===================================================== dashboard (v2) ===
-- Return type changes (publish_at, series_id), so drop and recreate.

drop function if exists organizer_event_stats(timestamptz, timestamptz);

create function organizer_event_stats(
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
  publish_at           timestamptz,
  series_id            uuid,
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
    m.image_url, m.community_image_path, m.source_name, m.publish_at, m.series_id,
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

-- ================================================================ admin ===
-- Same as before, plus a notification to the organizer and the shared
-- display rule.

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
declare
  v_old_status text;
begin
  if not is_admin() then
    raise exception 'Admins only' using errcode = '42501';
  end if;
  if p_status not in ('pending', 'approved', 'rejected', 'suspended') then
    raise exception 'Unknown status %', p_status;
  end if;

  select status into v_old_status from organizers where id = p_organizer_id;
  if not found then
    raise exception 'No organizer %', p_organizer_id;
  end if;

  update organizers
  set status = p_status,
      verified = coalesce(p_verified, verified)
  where id = p_organizer_id;

  update organizer_applications
  set review_note = p_note, reviewed_by = auth.uid(), reviewed_at = now()
  where organizer_id = p_organizer_id;

  if p_status is distinct from v_old_status and p_status in ('approved', 'rejected', 'suspended') then
    insert into notifications (user_id, kind, organizer_id, body)
    values (p_organizer_id, 'organizer_' || p_status, p_organizer_id, p_note);
  end if;

  update events e set can_display = event_display_ok(e, v)
  from venues v
  where v.id = e.venue_id and e.organizer_id = p_organizer_id;
end;
$$;
revoke all on function admin_review_organizer(uuid, text, text, boolean) from public;
grant execute on function admin_review_organizer(uuid, text, text, boolean) to authenticated;

-- ================================================================ digest ===

create or replace function organizer_digest_stats(p_organizer_id uuid, p_from timestamptz, p_to timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with mine as (select id, title, start_time, end_time, can_display from events where organizer_id = p_organizer_id),
  ix as (
    select i.event_id,
           count(*) filter (where kind = 'view') as views,
           count(*) filter (where kind = 'link_click') as clicks
    from event_interactions i join mine m on m.id = i.event_id
    where i.created_at >= p_from and i.created_at < p_to
    group by i.event_id
  ),
  top as (
    select m.title, ix.views from ix join mine m on m.id = ix.event_id order by ix.views desc limit 1
  )
  select jsonb_build_object(
    'views',         coalesce((select sum(views) from ix), 0),
    'link_clicks',   coalesce((select sum(clicks) from ix), 0),
    'going',         (select count(*) from event_going g join mine m on m.id = g.event_id where g.created_at >= p_from and g.created_at < p_to),
    'saves',         (select count(*) from saved_events s join mine m on m.id = s.event_id where s.created_at >= p_from and s.created_at < p_to),
    'new_followers', (select count(*) from organizer_follows f where f.organizer_id = p_organizer_id and f.created_at >= p_from and f.created_at < p_to),
    'upcoming',      (select count(*) from mine where can_display and coalesce(end_time, start_time) > now()),
    'top_event',     (select title from top),
    'top_event_views', (select views from top)
  );
$$;
revoke all on function organizer_digest_stats(uuid, timestamptz, timestamptz) from public;
grant execute on function organizer_digest_stats(uuid, timestamptz, timestamptz) to service_role;
