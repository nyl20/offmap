-- purge_orphaned_temporary_venues() (20261006000000) deletes any
-- non-permanent venue with zero remaining events, every hour via pg_cron.
-- lifetime_event_count is documented on that same migration as a sticky
-- counter specifically meant to survive purge_past_events() deleting the
-- underlying event rows, so a venue with sparse/monthly events still
-- accumulates evidence toward is_permanent promotion even while it
-- temporarily has zero live events. But the venue-row purge above undoes
-- that: once the venue's last live event is gone, the whole row —
-- including its lifetime_event_count — gets deleted outright. The next
-- time the same place is scraped, upsert_venue's ON CONFLICT has nothing
-- left to match, so it creates a brand-new row with a new id and the
-- counter reset to 0. Repeat forever: confirmed in
-- data/ingestion/logs/scrape.log, where the real-world venue "Bibliotheque"
-- (and ~180 others) got geocoded as a "new" venue multiple times at the
-- exact same coordinates, each incarnation getting its own id. Whichever
-- incarnation happens to be the one currently crossing the promotion
-- threshold is the only one venue search/the venue card can find — any
-- other incarnation's events become permanently invisible on that venue's
-- page even though they display correctly in event search (which has no
-- venue_id dependency, see getUpcomingEvents's search_vector match).
--
-- Fix: only purge a venue that has never once had a real event inserted
-- (lifetime_event_count = 0) — i.e. a true dead end, not a venue that's
-- just between events. A venue that's been flagged is_source_suspect can
-- never be promoted either way (recompute_venue_permanence excludes it, see
-- 20260830000000), so it gets no such grace — it stays eligible for purge
-- regardless of event history, same as before.
create or replace function purge_orphaned_temporary_venues()
returns integer
language sql
as $$
  with deleted as (
    delete from venues v
    where not v.is_permanent
      and (v.lifetime_event_count = 0 or v.is_source_suspect)
      and not exists (select 1 from events e where e.venue_id = v.id)
    returning v.id
  )
  select count(*)::integer from deleted;
$$;

-- --------------------------------------------------- existing-duplicate safety net ---

-- The fix above only stops *future* churn. Venues already split across
-- multiple ids by the bug (Bibliotheque et al.) stay split until a
-- maintenance pass merges them — the app layer works around it meanwhile
-- by looking up a venue's sibling ids (identical normalized_venue_name,
-- within 75m — same identity signature merge_duplicate_venues uses,
-- 20260710000000) and querying events across all of them, not just the one
-- id venue search returned. That lookup filters on normalized_venue_name
-- equality, which idx_venues_normalized_venue_name_trgm (gin_trgm_ops,
-- 20260802000000) doesn't serve efficiently — add a plain btree index for it.
create index idx_venues_normalized_venue_name
  on venues (normalized_venue_name)
  where normalized_venue_name is not null;
