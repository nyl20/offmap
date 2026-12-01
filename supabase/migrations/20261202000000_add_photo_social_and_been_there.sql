-- Photo likes/comments, and a "been there" marker separate from saved_*.
-- Mirrors the feedback board's idioms (20261201020000_add_feedback_board.sql)
-- wherever they apply: a junction table as the "did I already do this" guard
-- with a denormalized count kept current by an after-insert-or-delete
-- trigger, sticky is_hidden with no admin UI, and a public-read/
-- author-manages-own RLS split for comments.

-- ============================================= photo author FK retarget ====
-- venue_event_photos.uploaded_by_user_id currently references auth.users(id)
-- directly, which blocks a profiles!inner(username) embed — PostgREST can
-- only embed across a real FK, and the auth schema isn't exposed to the data
-- API at all. The feedback board hit this exact problem for
-- feedback_posts/feedback_comments.author_id and solved it by pointing at
-- profiles(id) instead; profiles.id is already a 1:1 mirror of auth.users.id
-- (every signup gets exactly one profiles row via handle_new_user(), see
-- 20260621000000_init_schema.sql), so this changes no referential semantics.
-- Scoped to photos only — reviews.author_id is untouched, out of scope here.

alter table venue_event_photos drop constraint venue_event_photos_uploaded_by_user_id_fkey;
alter table venue_event_photos add constraint venue_event_photos_uploaded_by_user_id_fkey
  foreign key (uploaded_by_user_id) references profiles(id) on delete cascade;

-- ===================================================== photo_likes ====
-- Pure junction table, no identity id — same shape as feedback_votes/
-- saved_events. One row per (photo, user); its existence is the like.

create table photo_likes (
  photo_id    bigint not null references venue_event_photos(id) on delete cascade,
  user_id     uuid not null references auth.users(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (photo_id, user_id)
);

create index idx_photo_likes_user_id on photo_likes (user_id);

alter table photo_likes enable row level security;

-- No public-select policy — nobody needs to read raw like rows
-- (venue_event_photos.like_count is the only thing ever displayed), and a
-- signed-in user only ever needs their own like ids, which this same
-- policy's select grant already covers.
create policy "Users manage own photo likes" on photo_likes
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

alter table venue_event_photos add column like_count integer not null default 0;

create function recompute_photo_like_count(p_photo_id bigint)
returns void
language plpgsql
as $$
begin
  update venue_event_photos set
    like_count = (select count(*) from photo_likes where photo_id = p_photo_id)
  where id = p_photo_id;
end;
$$;

create function trg_photo_likes_recompute_count_fn()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    perform recompute_photo_like_count(old.photo_id);
    return old;
  end if;
  perform recompute_photo_like_count(new.photo_id);
  return new;
end;
$$;

-- Insert/delete only — a like is a pure toggle, never updated in place.
create trigger trg_photo_likes_recompute_count
  after insert or delete on photo_likes
  for each row execute function trg_photo_likes_recompute_count_fn();

-- =================================================== photo_comments ====
-- Flat, no threading — same posture as feedback_comments. author_id
-- references profiles(id) directly from the start (no retarget needed,
-- unlike venue_event_photos' own uploader column above) so the
-- profiles!inner(username) embed works immediately.
--
-- No is_anonymous, unlike feedback_comments — nothing in this request asks
-- for anonymous photo comments, and Yelp/Google-style photo comments are
-- always attributed; adding it would be unrequested scope.

create table photo_comments (
  id          bigint generated always as identity primary key,
  photo_id    bigint not null references venue_event_photos(id) on delete cascade,
  author_id   uuid not null references profiles(id) on delete cascade,
  body        text not null,
  is_hidden   boolean not null default false,
  created_at  timestamptz not null default now()
);

create index idx_photo_comments_photo_id on photo_comments (photo_id);
create index idx_photo_comments_author_id on photo_comments (author_id);

alter table photo_comments enable row level security;

-- Also checks the PARENT photo's is_hidden, same reasoning as
-- feedback_comments' policy — a comment row being unhidden says nothing
-- about whether the photo it's attached to is still public.
create policy "Public read access to visible photo comments" on photo_comments
  for select using (
    not is_hidden
    and exists (
      select 1 from venue_event_photos p
      where p.id = photo_comments.photo_id and not p.is_hidden
    )
  );

create policy "Users manage own photo comments" on photo_comments
  for all to authenticated
  using (auth.uid() = author_id)
  with check (auth.uid() = author_id);

-- ============================================= content_reports (extend) ====
-- Widens the existing two-way XOR target to a three-way one so photo
-- comments are reportable too, keeping the reactive-moderation story
-- consistent app-wide rather than introducing a content type that can
-- never be reported.

alter table content_reports add column photo_comment_id bigint references photo_comments(id) on delete cascade;

alter table content_reports drop constraint reports_exactly_one_target;
alter table content_reports add constraint reports_exactly_one_target check (
  (case when review_id is not null then 1 else 0 end)
  + (case when photo_id is not null then 1 else 0 end)
  + (case when photo_comment_id is not null then 1 else 0 end) = 1
);

create index idx_content_reports_photo_comment_id on content_reports (photo_comment_id) where photo_comment_id is not null;
create unique index idx_content_reports_one_per_reporter_per_comment on content_reports (photo_comment_id, reporter_id) where photo_comment_id is not null;

-- Same sticky-threshold idiom as the existing two branches, extended with a
-- third. Threshold stays 3, matching apply_report_threshold()'s original.
create or replace function apply_report_threshold()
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
  elsif new.photo_comment_id is not null then
    select count(*) into v_count from content_reports where photo_comment_id = new.photo_comment_id;
    if v_count >= v_threshold then
      update photo_comments set is_hidden = true where id = new.photo_comment_id;
    end if;
  end if;
  return new;
end;
$$;

-- ============================================= been_venues / been_events ====
-- Exact mirror of saved_venues/saved_events — a separate marker from
-- saving/hearting a place, not a variant of it.

create table been_venues (
  user_id     uuid not null references auth.users(id) on delete cascade,
  venue_id    bigint not null references venues(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (user_id, venue_id)
);

alter table been_venues enable row level security;

create policy "Users manage own been venues" on been_venues
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

create table been_events (
  user_id     uuid not null references auth.users(id) on delete cascade,
  event_id    bigint not null references events(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (user_id, event_id)
);

alter table been_events enable row level security;

create policy "Users manage own been events" on been_events
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
