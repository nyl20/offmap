-- Fixes a pre-existing credit-safety gap in the geocoding pipeline,
-- independently motivated of the Metro Detroit expansion (it already
-- quietly affects any bad NYC address) but far more costly once a second
-- market exists: geocodePendingVenues() selects every venue WHERE
-- location IS NULL and retries it on every single nightly run, forever,
-- with no record that an address was already tried and failed. A venue
-- whose address is outside its market's geocode bbox (or that Mapbox simply
-- can't resolve) gets billed again on every run indefinitely.
--
-- These columns let data/ingestion/geocoding/mapbox.js cap retries and back
-- off, mirroring the 5-strikes pattern event_sources.consecutive_failure_count
-- already uses for the same kind of problem.
alter table venues
  add column geocode_failed_at timestamptz,
  add column geocode_attempt_count integer not null default 0;
