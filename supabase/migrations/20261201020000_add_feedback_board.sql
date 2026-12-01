-- Feature Recommendations & Bug Reports board — a public, upvotable,
-- commentable list of user-submitted feature ideas and bug reports,
-- surfaced on mobile's Profile screen and web's Account page (each via a
-- link to a standalone /feedback route, browsable without sign-in). Follows
-- the same idioms as 20261201000000_add_reviews_and_photos.sql wherever
-- they apply:
--   - bigint identity PKs for content tables, denormalized upvote_count
--     kept current by an after-insert-or-delete trigger (not a view),
--     sticky is_hidden with no admin UI to un-hide it, and a public-read/
--     author-manages-own RLS split.
--   - The single optional image lives directly on feedback_posts as a
--     nullable image_path (bucket-relative, reusing the existing
--     'user-photos' bucket unchanged — storage.foldername(name)[3] is
--     still the uploader's uid for a path like
--     'feedback/{post_id}/{author_id}/{uuid}.jpg', so the existing
--     "Authenticated users manage own user photos" policy needs zero
--     changes) rather than a child photos table, since this feature only
--     ever has at most one photo per post, unlike venue_event_photos'
--     many-per-target shape.
--   - content_reports is deliberately NOT extended to cover these tables in
--     v1 — nothing in the feature request asks for a report button here.
--     is_hidden still exists on both tables below purely so a human can
--     manually flip it via Studio/SQL if spam shows up, matching this
--     repo's no-admin-UI posture; there's just no automatic threshold
--     trigger populating it yet.
--
-- Deliberate deviation from reviews.author_id's precedent: author_id on
-- both tables below references profiles(id), not auth.users(id) directly.
-- profiles.id is already a 1:1 mirror of auth.users.id (every signup gets
-- exactly one profiles row via handle_new_user(), see
-- 20260621000000_init_schema.sql, with a cascading FK back to auth.users),
-- so this changes no referential semantics — but it IS required for
-- PostgREST to embed profiles!inner(username) in the same request as the
-- post/comment list (PostgREST only embeds across a real FK, and the auth
-- schema isn't exposed to the data API at all). Without this, every list
-- fetch would need a second batched profiles.in(ids) query merged
-- client-side just to show other users' usernames in the byline. profiles
-- is fully public-read (`using (true)`, see 20260621000000_init_schema.sql),
-- so this introduces no new exposure.

-- ==================================================== feedback_posts ====

create table feedback_posts (
  id            bigint generated always as identity primary key,
  kind          text not null check (kind in ('feature', 'bug')),
  title         text not null,
  description   text not null,
  author_id     uuid not null references profiles(id) on delete cascade,
  -- Display-layer only — ownership/RLS always use author_id regardless of
  -- this flag. "Anonymous" never means an anonymous-auth session; this app
  -- has no such precedent and isn't introducing one here.
  is_anonymous  boolean not null default false,
  -- 'dev_only' = a private submission: visible only to its author (see the
  -- select policy below), reviewed by a human directly via Studio/SQL —
  -- same posture as community_submissions
  -- (20261118030000_add_community_submissions.sql), not a public post with
  -- a different tag.
  visibility    text not null default 'public' check (visibility in ('public', 'dev_only')),
  -- Bucket-relative path into 'user-photos', set via a follow-up update
  -- once the post row (and therefore its id, which the upload path embeds)
  -- exists. Null until then, and whenever no image was attached at all.
  image_path    text,
  -- Kept current by trg_feedback_votes_recompute_count below; never
  -- written to directly by the app.
  upvote_count  integer not null default 0,
  is_hidden     boolean not null default false,
  created_at    timestamptz not null default now()
);

create index idx_feedback_posts_author_id on feedback_posts (author_id);
create index idx_feedback_posts_visibility on feedback_posts (visibility);

alter table feedback_posts enable row level security;

create policy "Public read access to visible feedback posts" on feedback_posts
  for select using (visibility = 'public' and not is_hidden);

-- Authors can always see/edit/delete their own post regardless of
-- visibility/is_hidden — this is the only way a dev_only row is ever
-- selectable (nobody else's public-read policy above ever matches
-- visibility = 'dev_only'), and it's also how a hidden post still shows
-- "your post was hidden" to its author, same reasoning as reviews' policy.
create policy "Users manage own feedback posts" on feedback_posts
  for all to authenticated
  using (auth.uid() = author_id)
  with check (auth.uid() = author_id);

-- ==================================================== feedback_votes ====
-- Pure junction table, no identity id — same shape as saved_events/
-- saved_venues, not the bigint-identity shape used for the content tables
-- above. One row per (post, voter); its mere existence is the vote.

create table feedback_votes (
  feedback_post_id  bigint not null references feedback_posts(id) on delete cascade,
  voter_id          uuid not null references auth.users(id) on delete cascade,
  created_at        timestamptz not null default now(),
  primary key (feedback_post_id, voter_id)
);

create index idx_feedback_votes_voter_id on feedback_votes (voter_id);

alter table feedback_votes enable row level security;

-- No public-select policy at all — nobody needs to read raw vote rows
-- (feedback_posts.upvote_count is the only thing the board ever displays),
-- and a signed-in voter only ever needs their own vote ids
-- (getMyFeedbackVoteIds), which this same policy's select grant covers.
create policy "Users manage own feedback votes" on feedback_votes
  for all to authenticated
  using (auth.uid() = voter_id)
  with check (auth.uid() = voter_id);

create function recompute_feedback_upvote_count(p_feedback_post_id bigint)
returns void
language plpgsql
as $$
begin
  update feedback_posts set
    upvote_count = (select count(*) from feedback_votes where feedback_post_id = p_feedback_post_id)
  where id = p_feedback_post_id;
end;
$$;

create function trg_feedback_votes_recompute_count_fn()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    perform recompute_feedback_upvote_count(old.feedback_post_id);
    return old;
  end if;
  perform recompute_feedback_upvote_count(new.feedback_post_id);
  return new;
end;
$$;

-- Insert/delete only, unlike trg_reviews_recompute_stats — a vote is a pure
-- toggle (cast/retract), never updated in place.
create trigger trg_feedback_votes_recompute_count
  after insert or delete on feedback_votes
  for each row execute function trg_feedback_votes_recompute_count_fn();

-- ================================================== feedback_comments ====

create table feedback_comments (
  id                bigint generated always as identity primary key,
  feedback_post_id  bigint not null references feedback_posts(id) on delete cascade,
  author_id         uuid not null references profiles(id) on delete cascade,
  body              text not null,
  is_anonymous      boolean not null default false,
  is_hidden         boolean not null default false,
  created_at        timestamptz not null default now()
);

create index idx_feedback_comments_post_id on feedback_comments (feedback_post_id);
create index idx_feedback_comments_author_id on feedback_comments (author_id);

alter table feedback_comments enable row level security;

-- Unlike reviews' public-read policy, this one also has to check the
-- PARENT post's visibility/is_hidden — a comment row being unhidden says
-- nothing about whether the post it's attached to is public, so without
-- this exists() a comment on a dev_only or hidden post would leak through
-- this table's own RLS even though the post itself correctly stays hidden
-- via its own table's RLS.
create policy "Public read access to visible feedback comments" on feedback_comments
  for select using (
    not is_hidden
    and exists (
      select 1 from feedback_posts p
      where p.id = feedback_comments.feedback_post_id
        and p.visibility = 'public'
        and p.is_hidden = false
    )
  );

-- Same "manage own" shape as feedback_posts/reviews. Does not additionally
-- check the parent post's visibility on insert — a signed-in user could in
-- principle insert a comment row against a dev_only post id they don't own
-- and can't otherwise discover, even though neither they nor (per the
-- policy above) anyone but the post's author could ever read it back
-- afterward. Accepted v1 gap, not exploitable for anything beyond a
-- harmless unreadable row.
create policy "Users manage own feedback comments" on feedback_comments
  for all to authenticated
  using (auth.uid() = author_id)
  with check (auth.uid() = author_id);
