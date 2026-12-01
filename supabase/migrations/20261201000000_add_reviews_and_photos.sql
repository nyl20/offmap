-- User-generated reviews (rating + optional text) and photos on venues/
-- events, plus a reactive report/moderation path. Auto-publishes immediately
-- (no approval queue) — this repo has no admin UI today, so moderation is
-- cheap client-side pre-filters (packages/shared's photo-prefilter, applied
-- before upload) plus this migration's report-threshold trigger, not a
-- human-reviewed staging table like community_submissions.
--
-- Design choices, each following an existing idiom in this schema rather
-- than introducing a new one:
--   - Two nullable FKs + an XOR check (not a polymorphic (type, id) pair) —
--     mirrors community_submissions/social_import_drafts' typed-FK style;
--     no polymorphic-association precedent exists here.
--   - Denormalized columns kept in sync by triggers (not SQL views) — same
--     shape as is_source_suspect/lifetime_event_count
--     (20260830000000_add_venue_source_suspect_flag.sql,
--     20261006000000_add_dynamic_venue_permanence.sql); no view precedent
--     exists in this schema for anything resembling derived display state.
--   - "One review per author per target" is enforced via two partial unique
--     indexes rather than `unique nulls not distinct` (PG15+ only) — safer
--     given there's no confirmed Postgres version for the hosted project
--     (packages/db/README.md: no Supabase CLI project link exists yet).
--   - venues.community_image_path/events.community_image_path store a
--     bucket-relative Storage path, not a full URL — this migration has no
--     reliable way to know the project's public Supabase URL to bake into a
--     materialized string, so the app layer (which already has that URL in
--     env) constructs the public URL at render time, same as it already
--     does for individual venue_event_photos rows.

-- ============================================================= reviews ====

create table reviews (
  id          bigint generated always as identity primary key,
  venue_id    bigint references venues(id) on delete cascade,
  event_id    bigint references events(id) on delete cascade,
  author_id   uuid not null references auth.users(id) on delete cascade,
  rating      smallint not null check (rating between 1 and 5),
  body        text,
  -- Sticky — only ever flipped true (by apply_report_threshold() below or
  -- manual Studio/SQL moderation), never auto-cleared. Un-hiding is a
  -- manual update, an accepted v1 limit given there's no admin UI.
  is_hidden   boolean not null default false,
  created_at  timestamptz not null default now(),
  edited_at   timestamptz,

  constraint reviews_exactly_one_target
    check ((venue_id is not null) <> (event_id is not null))
);

create index idx_reviews_venue_id on reviews (venue_id) where venue_id is not null;
create index idx_reviews_event_id on reviews (event_id) where event_id is not null;
create index idx_reviews_author_id on reviews (author_id);
create unique index idx_reviews_one_per_author_per_venue on reviews (venue_id, author_id) where venue_id is not null;
create unique index idx_reviews_one_per_author_per_event on reviews (event_id, author_id) where event_id is not null;

-- Only bumps edited_at when the author actually changed the review's
-- content — NOT when apply_report_threshold() below flips is_hidden, which
-- is moderation state, not an edit.
create function set_review_edited_at()
returns trigger
language plpgsql
as $$
begin
  if new.rating is distinct from old.rating or new.body is distinct from old.body then
    new.edited_at := now();
  end if;
  return new;
end;
$$;

create trigger trg_reviews_set_edited_at
  before update on reviews
  for each row execute function set_review_edited_at();

alter table reviews enable row level security;

create policy "Public read access to visible reviews" on reviews
  for select using (not is_hidden);

-- Authors can read/update/delete their own review even while hidden (e.g. to
-- show them "your review was reported and hidden") — this policy is OR'd
-- with the public-read one above, not a replacement for it. Unlike
-- community_submissions' "immutable after creation" stance, reviews are
-- editable/deletable by their author, matching Yelp/Google precedent.
create policy "Users manage own reviews" on reviews
  for all to authenticated
  using (auth.uid() = author_id)
  with check (auth.uid() = author_id);

-- ================================================= venue_event_photos ====
-- One shared table for both review-attached photos (review_id set) and
-- standalone "add a photo" contributions (review_id null) — they differ
-- only in that one flag; splitting them would duplicate moderation/RLS/
-- display-resolution logic below for no benefit.

create table venue_event_photos (
  id                    bigint generated always as identity primary key,
  venue_id              bigint references venues(id) on delete cascade,
  event_id              bigint references events(id) on delete cascade,
  review_id             bigint references reviews(id) on delete cascade,
  uploaded_by_user_id   uuid not null references auth.users(id) on delete cascade,
  -- Bucket-relative path into the 'user-photos' Storage bucket created
  -- below, e.g. "venue/123/<uploaded_by_user_id>/<uuid>.jpg" — not a full
  -- URL; see migration header comment.
  storage_path          text not null,
  width                 integer,
  height                integer,
  is_hidden             boolean not null default false,
  created_at            timestamptz not null default now(),

  constraint photos_exactly_one_target
    check ((venue_id is not null) <> (event_id is not null))
);

create index idx_venue_event_photos_venue_id on venue_event_photos (venue_id) where venue_id is not null;
create index idx_venue_event_photos_event_id on venue_event_photos (event_id) where event_id is not null;
create index idx_venue_event_photos_review_id on venue_event_photos (review_id) where review_id is not null;
create index idx_venue_event_photos_uploaded_by on venue_event_photos (uploaded_by_user_id);

-- A review-attached photo's venue_id/event_id must agree with its parent
-- review's — a same-row check constraint can't see the parent row, so this
-- copies it in instead of trusting the client to pass matching values.
create function sync_photo_target_from_review()
returns trigger
language plpgsql
as $$
begin
  if new.review_id is not null then
    select venue_id, event_id into new.venue_id, new.event_id
    from reviews where id = new.review_id;
  end if;
  return new;
end;
$$;

create trigger trg_sync_photo_target_from_review
  before insert on venue_event_photos
  for each row execute function sync_photo_target_from_review();

alter table venue_event_photos enable row level security;

create policy "Public read access to visible photos" on venue_event_photos
  for select using (not is_hidden);

create policy "Users manage own photos" on venue_event_photos
  for all to authenticated
  using (auth.uid() = uploaded_by_user_id)
  with check (auth.uid() = uploaded_by_user_id);

-- ============================================ rating & photo aggregates ====
-- Denormalized onto venues/events and kept current by triggers below, same
-- shape as bump_venue_event_stats() — avoids an N+1 join on every card/list
-- view, the same reason VENUE_SELECT/EVENT_WITH_VENUE_SELECT in
-- packages/db/src/queries.ts are flat column lists in the first place.

alter table venues add column community_image_path text;
alter table venues add column rating_avg numeric(2,1);
alter table venues add column rating_count integer not null default 0;

alter table events add column community_image_path text;
alter table events add column rating_avg numeric(2,1);
alter table events add column rating_count integer not null default 0;

create function recompute_rating_stats(p_venue_id bigint, p_event_id bigint)
returns void
language plpgsql
as $$
begin
  if p_venue_id is not null then
    update venues set
      rating_avg   = (select round(avg(rating), 1) from reviews where venue_id = p_venue_id and not is_hidden),
      rating_count = (select count(*) from reviews where venue_id = p_venue_id and not is_hidden)
    where id = p_venue_id;
  end if;
  if p_event_id is not null then
    update events set
      rating_avg   = (select round(avg(rating), 1) from reviews where event_id = p_event_id and not is_hidden),
      rating_count = (select count(*) from reviews where event_id = p_event_id and not is_hidden)
    where id = p_event_id;
  end if;
end;
$$;

create function trg_reviews_recompute_stats_fn()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    perform recompute_rating_stats(old.venue_id, old.event_id);
    return old;
  end if;
  perform recompute_rating_stats(new.venue_id, new.event_id);
  return new;
end;
$$;

-- Fires on UPDATE too, not just INSERT/DELETE — a review's rating can
-- change (author edit) or its is_hidden can flip (report threshold /
-- manual moderation), and both must be reflected in the aggregate.
create trigger trg_reviews_recompute_stats
  after insert or update or delete on reviews
  for each row execute function trg_reviews_recompute_stats_fn();

create function recompute_community_image_path(p_venue_id bigint, p_event_id bigint)
returns void
language plpgsql
as $$
begin
  if p_venue_id is not null then
    update venues set community_image_path = (
      select storage_path from venue_event_photos
      where venue_id = p_venue_id and not is_hidden
      order by created_at asc limit 1
    )
    where id = p_venue_id;
  end if;
  if p_event_id is not null then
    update events set community_image_path = (
      select storage_path from venue_event_photos
      where event_id = p_event_id and not is_hidden
      order by created_at asc limit 1
    )
    where id = p_event_id;
  end if;
end;
$$;

create function trg_photos_recompute_community_image_fn()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    perform recompute_community_image_path(old.venue_id, old.event_id);
    return old;
  end if;
  perform recompute_community_image_path(new.venue_id, new.event_id);
  return new;
end;
$$;

-- Oldest-non-hidden-photo-first (not newest) so the display photo doesn't
-- flap every time someone adds a new one. image_url (scraper-owned) is
-- untouched by this — app code coalesces image_url, then community_image_path.
create trigger trg_photos_recompute_community_image
  after insert or update or delete on venue_event_photos
  for each row execute function trg_photos_recompute_community_image_fn();

-- ======================================================= content_reports ====
-- Insert-only from the client, no select policy at all — same "staged
-- content reviewed via Studio/SQL, not a client-visible table" shape as
-- community_submissions. service_role (Studio/direct psql) bypasses RLS and
-- can always read these directly.

create table content_reports (
  id          bigint generated always as identity primary key,
  review_id   bigint references reviews(id) on delete cascade,
  photo_id    bigint references venue_event_photos(id) on delete cascade,
  reporter_id uuid not null references auth.users(id) on delete cascade,
  reason      text not null check (reason in ('spam', 'offensive', 'not_relevant', 'other')),
  note        text,
  created_at  timestamptz not null default now(),

  constraint reports_exactly_one_target
    check ((review_id is not null) <> (photo_id is not null))
);

create index idx_content_reports_review_id on content_reports (review_id) where review_id is not null;
create index idx_content_reports_photo_id on content_reports (photo_id) where photo_id is not null;
create unique index idx_content_reports_one_per_reporter_per_review on content_reports (review_id, reporter_id) where review_id is not null;
create unique index idx_content_reports_one_per_reporter_per_photo on content_reports (photo_id, reporter_id) where photo_id is not null;

alter table content_reports enable row level security;

create policy "Users insert own reports" on content_reports
  for insert to authenticated
  with check (auth.uid() = reporter_id);

-- Sticky quarantine, same spirit as is_source_suspect: only ever hides,
-- never un-hides automatically. Threshold of 3 is a guess with no empirical
-- basis (unlike isIrrelevantVenueName's patterns, which were tuned against
-- real scraped data) — revisit once real report volume exists. Without
-- this, "moderate reactively" would just mean "nothing happens until
-- someone remembers to query Studio," since there's no admin UI to nudge a
-- human otherwise.
create function apply_report_threshold()
returns trigger
language plpgsql
as $$
declare
  v_count integer;
  v_threshold constant integer := 3;
begin
  if new.review_id is not null then
    select count(*) into v_count from content_reports where review_id = new.review_id;
    if v_count >= v_threshold then
      update reviews set is_hidden = true where id = new.review_id;
    end if;
  elsif new.photo_id is not null then
    select count(*) into v_count from content_reports where photo_id = new.photo_id;
    if v_count >= v_threshold then
      update venue_event_photos set is_hidden = true where id = new.photo_id;
    end if;
  end if;
  return new;
end;
$$;

create trigger trg_apply_report_threshold
  after insert on content_reports
  for each row execute function apply_report_threshold();

-- =========================================================== storage ====
-- No Supabase Storage bucket exists anywhere in this project today — this
-- is the first one. Created via SQL (not the dashboard) to stay
-- version-controlled like everything else here.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('user-photos', 'user-photos', true, 8388608, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- Path convention: {venue|event}/{entity_id}/{uploaded_by_user_id}/{uuid}.{ext}
-- storage.foldername(name) splits that into folder segments (1-indexed);
-- [3] is uploaded_by_user_id. This is the standard Supabase path-embedded-
-- ownership idiom for Storage RLS — no precedent for it in this repo since
-- Storage is unused today, but it's the documented way to scope writes
-- without a custom API layer in front of Storage.

create policy "Public read access to user photos" on storage.objects
  for select using (bucket_id = 'user-photos');

create policy "Authenticated users manage own user photos" on storage.objects
  for all to authenticated
  using (bucket_id = 'user-photos' and (storage.foldername(name))[3] = auth.uid()::text)
  with check (bucket_id = 'user-photos' and (storage.foldername(name))[3] = auth.uid()::text);
