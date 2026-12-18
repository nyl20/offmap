-- Community submission review: checks, approval, and credit.
--
-- community_submissions (the /suggest form, web + mobile) was a dead end:
-- rows sat at 'pending' with nothing to review or promote them. This adds:
--
--   * review columns: what the submission became (venue_id / event_id), the
--     automatic check results + enrichment proposal (review_data, written by
--     data/ingestion/db/submission-checks.js), who reviewed it and when
--   * celebrated_at: when the submitter saw the confetti thank-you popup
--   * followed_up_at: when post-approval enrichment ran (event-source
--     candidate for the venue's website, in the ingestion runner)
--   * category_hints: optional category chips from the form
--   * status 'duplicate' = "already on the map" (no points, no sticker)
--   * the word-list filter on name/description (same as reviews)
--   * notifications for approved / already-on-map submissions
--   * admin_review_submission(): the one place status changes
--   * mark_submissions_celebrated(): submitter dismisses the popup
--   * get_listing_credit(): public "shared by @username" lookup for the
--     detail-page sticker. Deliberately NOT venues/events.submitted_by_user_id:
--     organizer events and organizer-created venues set that too, and they
--     aren't community submissions.
--
-- Apply BEFORE deploying the web app (it selects the new columns and calls
-- the new functions) and before the next ingestion run. Follows
-- 20261226000000. Safe to re-run.

-- ── columns ────────────────────────────────────────────────────────────────

alter table public.community_submissions
  add column if not exists venue_id       bigint references public.venues(id) on delete set null,
  add column if not exists event_id       bigint references public.events(id) on delete set null,
  add column if not exists category_hints text[],
  add column if not exists review_data    jsonb,
  add column if not exists checked_at     timestamptz,
  add column if not exists reviewed_by    uuid references auth.users(id) on delete set null,
  add column if not exists reviewed_at    timestamptz,
  add column if not exists review_note    text,
  add column if not exists celebrated_at  timestamptz,
  add column if not exists followed_up_at timestamptz;

alter table public.community_submissions drop constraint if exists community_submissions_status_check;
alter table public.community_submissions add constraint community_submissions_status_check
  check (status in ('pending', 'promoted', 'duplicate', 'discarded'));

-- Same list as packages/shared/src/categories.ts and the venues/events checks.
alter table public.community_submissions drop constraint if exists community_submissions_category_hints_check;
alter table public.community_submissions add constraint community_submissions_category_hints_check
  check (
    category_hints is null
    or (
      cardinality(category_hints) <= 3
      and category_hints <@ array[
        'Music', 'Nightlife', 'Visual Arts & Museums', 'Arts & Crafts',
        'Arts & Performance', 'Outdoors & Nature', 'Community & Culture',
        'Talks & Education', 'Wellness', 'Fashion', 'Shopping'
      ]::text[]
    )
  );

create index if not exists idx_community_submissions_venue on public.community_submissions (venue_id) where venue_id is not null;
create index if not exists idx_community_submissions_event on public.community_submissions (event_id) where event_id is not null;

-- ── admin read access ──────────────────────────────────────────────────────
-- Writes stay with admin_review_submission() and the service role.

drop policy if exists "Admins view all community submissions" on public.community_submissions;
create policy "Admins view all community submissions" on public.community_submissions
  for select to authenticated
  using (is_admin());

-- The submitter's own update policy (attach a photo while pending) would also
-- let them change status or the new review columns. Pin those for anyone who
-- isn't a privileged writer.
create or replace function public.community_submissions_guard()
returns trigger
language plpgsql
as $$
begin
  if is_privileged_writer() then return new; end if;
  new.status         := old.status;
  new.venue_id       := old.venue_id;
  new.event_id       := old.event_id;
  new.review_data    := old.review_data;
  new.checked_at     := old.checked_at;
  new.reviewed_by    := old.reviewed_by;
  new.reviewed_at    := old.reviewed_at;
  new.review_note    := old.review_note;
  new.celebrated_at  := old.celebrated_at;
  new.followed_up_at := old.followed_up_at;
  new.submitted_by_user_id := old.submitted_by_user_id;
  return new;
end;
$$;

drop trigger if exists community_submissions_guard on public.community_submissions;
create trigger community_submissions_guard
  before update on public.community_submissions
  for each row execute function public.community_submissions_guard();

-- ── word-list filter ───────────────────────────────────────────────────────
-- reject_blocked_text() reads new.body, so this table gets its own wrapper.

create or replace function public.reject_blocked_submission_text()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if contains_blocked_term(new.name)
     or (new.description is not null and btrim(new.description) <> '' and contains_blocked_term(new.description)) then
    raise exception 'blocked_content'
      using errcode = 'OMBLK',
            hint = 'This text contains language that isn''t allowed.';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_community_submissions_reject_blocked_text on public.community_submissions;
create trigger trg_community_submissions_reject_blocked_text
  before insert or update of name, description on public.community_submissions
  for each row execute function public.reject_blocked_submission_text();

-- ── notifications ──────────────────────────────────────────────────────────

alter table public.notifications
  add column if not exists venue_id      bigint references public.venues(id) on delete cascade,
  add column if not exists submission_id bigint references public.community_submissions(id) on delete cascade;

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in (
    'new_event', 'cohost_invite',
    'organizer_approved', 'organizer_rejected', 'organizer_suspended',
    'submission_approved', 'submission_duplicate'
  ));

-- Same guard as before, plus the two new columns.
create or replace function public.notifications_guard()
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
  new.venue_id := old.venue_id;
  new.submission_id := old.submission_id;
  new.body := old.body;
  new.created_at := old.created_at;
  return new;
end;
$$;

-- ── admin_review_submission ────────────────────────────────────────────────
-- Records the outcome. Creating the venue/event row happens before this, in
-- the web app's service-role route (geocoding + storage copy can't run here).

create or replace function public.admin_review_submission(
  p_id       bigint,
  p_status   text,
  p_venue_id bigint default null,
  p_event_id bigint default null,
  p_note     text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  s community_submissions%rowtype;
begin
  -- Not is_privileged_writer(): inside a security definer function
  -- current_user is the owner, so that check would pass for everyone.
  if not (is_admin() or coalesce(auth.role(), '') = 'service_role') then
    raise exception 'Admins only' using errcode = '42501';
  end if;
  if p_status not in ('pending', 'promoted', 'duplicate', 'discarded') then
    raise exception 'Unknown status %', p_status;
  end if;
  if p_status in ('promoted', 'duplicate') and p_venue_id is null and p_event_id is null then
    raise exception 'An approved submission needs a venue or event';
  end if;

  select * into s from community_submissions where id = p_id for update;
  if not found then
    raise exception 'No submission %', p_id;
  end if;

  update community_submissions
  set status      = p_status,
      venue_id    = coalesce(p_venue_id, venue_id),
      event_id    = coalesce(p_event_id, event_id),
      review_note = p_note,
      reviewed_by = coalesce(auth.uid(), reviewed_by),
      reviewed_at = now()
  where id = p_id;

  if s.submitted_by_user_id is not null
     and p_status is distinct from s.status
     and p_status in ('promoted', 'duplicate') then
    insert into notifications (user_id, kind, event_id, venue_id, submission_id, body)
    values (
      s.submitted_by_user_id,
      case p_status when 'promoted' then 'submission_approved' else 'submission_duplicate' end,
      p_event_id, p_venue_id, p_id, s.name
    );
  end if;

  if p_venue_id is not null then
    update venues v set can_display = venue_display_ok(v) where v.id = p_venue_id;
    perform refresh_venue_live_event_counts(p_venue_id);
  end if;
  if p_event_id is not null then
    perform refresh_event_display(p_event_id);
  end if;
end;
$$;
revoke all on function public.admin_review_submission(bigint, text, bigint, bigint, text) from public, anon;
grant execute on function public.admin_review_submission(bigint, text, bigint, bigint, text) to authenticated, service_role;

-- ── mark_submissions_celebrated ────────────────────────────────────────────

create or replace function public.mark_submissions_celebrated(p_ids bigint[])
returns integer
language sql
security definer
set search_path = public
as $$
  with updated as (
    update community_submissions
    set celebrated_at = now()
    where id = any(p_ids)
      and submitted_by_user_id = auth.uid()
      and status = 'promoted'
      and celebrated_at is null
    returning id
  )
  select count(*)::integer from updated;
$$;
revoke all on function public.mark_submissions_celebrated(bigint[]) from public, anon;
grant execute on function public.mark_submissions_celebrated(bigint[]) to authenticated;

-- ── get_listing_credit ─────────────────────────────────────────────────────
-- The earliest approved submitter of a listing, for the "shared by" sticker.
-- Exposes only the public username.

create or replace function public.get_listing_credit(p_kind text, p_id bigint)
returns table (username text)
language sql
stable
security definer
set search_path = public
as $$
  select p.username
  from community_submissions s
  join profiles p on p.id = s.submitted_by_user_id
  where s.status = 'promoted'
    and (
      (p_kind = 'venue' and s.venue_id = p_id)
      or (p_kind = 'event' and s.event_id = p_id)
    )
  order by s.reviewed_at nulls last, s.id
  limit 1;
$$;
grant execute on function public.get_listing_credit(text, bigint) to anon, authenticated;
