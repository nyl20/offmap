-- event_sources also needs a market tag: the genericurl scraper
-- (data/ingestion/scrapers/genericurl/) reads a source's market and stamps
-- it onto every row it produces, so upsert_venue validates/writes the right
-- market for venues discovered through a generic-URL source. Separate
-- migration from 20261118040000 — different table, different concern,
-- matching this repo's one-concern-per-migration convention.
--
-- The DEFAULT backfills every existing source correctly, since all current
-- event_sources rows are in fact NYC-area sources. No new index — low row
-- count (tens to low hundreds), a sequential scan is irrelevant at this
-- scale, unlike venues/events.
alter table event_sources
  add column market text not null default 'nyc'
    check (market in ('nyc', 'metro-detroit'));
