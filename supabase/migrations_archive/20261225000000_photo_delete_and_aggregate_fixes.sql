-- Photo deletion support + fix for the denormalized photo/review aggregates.
--
-- Deleting a photo needs no new policy: "Users manage own photos" on
-- venue_event_photos and "Authenticated users manage own user photos" on
-- storage.objects (20261201000000_add_reviews_and_photos.sql) already let an
-- uploader delete their own row and file.
--
-- What was broken: the recompute_* trigger helpers ran as the calling user
-- (security invoker, the default), so their UPDATEs of venues / events /
-- someone else's venue_event_photos row were silently filtered to zero rows
-- by RLS. Result: venues.community_image_path and events.community_image_path
-- were never set, rating_avg/rating_count never moved, and like_count only
-- counted when you liked your own photo. Deleting a photo would equally fail
-- to clear a cover image that pointed at it.
--
-- Fix: the trigger functions run as their owner (security definer), and the
-- recompute_* functions they call inherit that. Trigger functions can't be
-- called over /rpc, and each one only recomputes from the source table, so
-- nothing new is exposed. search_path is pinned, as for every security
-- definer function.

alter function trg_photos_recompute_community_image_fn() security definer set search_path = public;
alter function trg_reviews_recompute_stats_fn() security definer set search_path = public;
alter function trg_photo_likes_recompute_count_fn() security definer set search_path = public;

-- Backfill everything the broken triggers missed. Safe to re-run.
select recompute_community_image_path(v.venue_id, null)
from (select distinct venue_id from venue_event_photos where venue_id is not null) v;
select recompute_community_image_path(null, e.event_id)
from (select distinct event_id from venue_event_photos where event_id is not null) e;

select recompute_rating_stats(v.venue_id, null)
from (select distinct venue_id from reviews where venue_id is not null) v;
select recompute_rating_stats(null, e.event_id)
from (select distinct event_id from reviews where event_id is not null) e;

update venue_event_photos p
set like_count = (select count(*) from photo_likes l where l.photo_id = p.id)
where like_count is distinct from (select count(*) from photo_likes l where l.photo_id = p.id);
