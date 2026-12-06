-- Pin search_path on the organizer functions that didn't set one.
--
-- Bug (found 2026-12-05 in the organizer end-to-end test): deleting an
-- admin who had reviewed an organizer application failed with GoTrue's
-- generic "Database error deleting user". Supabase Auth runs its deletes in
-- a session whose search_path is the `auth` schema. Deleting the user
-- sets organizer_applications.reviewed_by to null (ON DELETE SET NULL),
-- which fires organizer_applications_guard, whose body calls
-- is_privileged_writer() unqualified — not found on the `auth` search
-- path, so the whole delete aborted. Reproduced in PGlite with
-- `set search_path = auth`.
--
-- Any trigger or helper that can fire inside an Auth-initiated cascade has
-- the same exposure, so every function the organizer migrations created
-- without a pinned search_path gets one. None of these are security
-- definer, so this changes name resolution only — current_user (which the
-- guards check) is unaffected.
--
-- Safe to apply any time; no data or signature changes.

alter function is_privileged_writer() set search_path = public;
alter function organizers_guard() set search_path = public;
alter function organizer_applications_guard() set search_path = public;
alter function notifications_guard() set search_path = public;
alter function event_cohosts_guard() set search_path = public;
alter function venue_display_ok(venues) set search_path = public;
alter function event_display_ok(events, venues) set search_path = public;
alter function recompute_venue_can_display() set search_path = public;
alter function recompute_can_display() set search_path = public;
alter function purge_past_events() set search_path = public;
