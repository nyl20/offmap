-- purge_past_events() (see 20260717000000_auto_purge_past_events.sql) only
-- ever checked start_time, so a multi-day event that's already STARTED but
-- hasn't ENDED yet (a gallery exhibition running for weeks, e.g.
-- bureau-inc.com's listings via the new scrapers/bureau.js — "Sep 10 -
-- Oct 24" is already in progress by the time it's first scraped, since
-- that's exactly when a gallery starts listing it) got deleted by this
-- hourly cron job within an hour of being inserted, as if it had already
-- ended on its start date. Same bug, same fix, in runner.js's insert-time
-- guard (see pipelines/runner.js) — both now treat an event as over only
-- once its END has passed, falling back to start_time for events with no
-- end_time at all (the common case: a one-time talk/show/party, where
-- start and "over" are the same moment).

create or replace function purge_past_events()
returns integer
language sql
as $$
  with deleted as (
    delete from events where coalesce(end_time, start_time) < now() returning id
  )
  select count(*)::integer from deleted;
$$;
