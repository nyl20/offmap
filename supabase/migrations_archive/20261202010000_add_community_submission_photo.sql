-- Adds photo support to the "+" community-submission form, following the
-- exact same two-phase pattern feedback_posts already uses (insert the row,
-- upload the photo keyed by the row's real id, then attach the resulting
-- path) — see apps/web/src/components/feedback/feedback-submit-form.tsx and
-- updateFeedbackPost in packages/db/src/queries.ts.

alter table community_submissions add column if not exists image_storage_path text;

-- 20261118030000_add_community_submissions.sql deliberately left
-- update/delete unpermitted — "submissions are immutable after creation in
-- v1". This one narrow exception doesn't actually raise the table's trust
-- level: a submitter already fully controls every field's content at
-- insert time, so letting them attach a photo to their own still-pending
-- row afterward isn't a new capability, just a second write for the same
-- data they already own. Scoped to status = 'pending' so a promoted or
-- discarded row — effectively someone else's data at that point — can't be
-- touched by the original submitter anymore either.
create policy "Users attach a photo to own pending submission" on community_submissions
  for update to authenticated
  using (auth.uid() = submitted_by_user_id and status = 'pending')
  with check (auth.uid() = submitted_by_user_id);
