-- Staging table for the mobile app's "+" community-submission form (v1).
-- Mirrors the trust model social_import_drafts explicitly does NOT have:
-- that table is locked to service_role only (ingestion API writes it), but
-- this one needs direct authenticated-client inserts since there is no
-- backend in front of the mobile app — only Supabase RLS. Promotion into
-- real venues/events rows is a manual step for now (no admin UI yet for
-- any staging table in this repo) — a human or future script reads a
-- 'pending' row here and calls upsert_venue/insert_event (or the Node
-- upsertVenue/insertEvent funnel helpers in data/ingestion/db/funnel.js)
-- directly, connected as a role that bypasses RLS, same as every other
-- writer in this schema.

create table community_submissions (
  id                    bigint generated always as identity primary key,
  kind                  text not null check (kind in ('event', 'place')),
  name                  text not null,
  link                  text not null,
  address               text not null,
  -- Required only for kind = 'event'; enforced at the app layer and backed
  -- by the check constraint below as a defense-in-depth net.
  start_time            timestamptz,
  -- Plain text, not numeric — holds either a preset bucket ("$10-$20",
  -- "Donation encouraged") or a free-typed custom value. Events-only in
  -- v1, matching events.price_text/is_free (venues has no price column).
  price_text            text,
  description           text,
  submitted_by_user_id  uuid references auth.users(id) on delete set null,
  status                text not null default 'pending' check (status in ('pending', 'promoted', 'discarded')),
  created_at            timestamptz not null default now(),

  constraint community_submissions_event_requires_start_time
    check (kind <> 'event' or start_time is not null)
);

create index idx_community_submissions_status on community_submissions (status);
create index idx_community_submissions_submitted_by on community_submissions (submitted_by_user_id);

alter table community_submissions enable row level security;

-- Separate insert/select policies (rather than one `for all`) so that
-- update/delete stay unpermitted by default — submissions are immutable
-- after creation in v1. No anon policy either: unlike venues/events, this
-- table isn't meant to be publicly browsable before a human promotes a row.

create policy "Users insert own community submissions" on community_submissions
  for insert to authenticated
  with check (auth.uid() = submitted_by_user_id);

create policy "Users view own community submissions" on community_submissions
  for select to authenticated
  using (auth.uid() = submitted_by_user_id);
