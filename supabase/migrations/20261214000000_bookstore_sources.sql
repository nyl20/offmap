-- Bookstore events push (2026-12-06): per-source category fallback and a
-- new deterministic detection tier for the generic-URL scraper.
--
--   * event_sources.fallback_category_hints — categories applied to a
--     source's events only when classify.js found nothing more specific
--     (e.g. ['Talks & Education'] for an independent bookstore's events
--     page, so an untitled-genre "An Evening with <Author>" is still
--     categorized, while a crochet night there stays Arts & Crafts).
--     Read by data/ingestion/scrapers/genericurl/index.js toEventRow;
--     written by pipelines/seed-sources.js / discover-sources.js.
--
--   * detection_tier 'calendar_links' — events read from a page's
--     "Add to calendar" (Google Calendar template / Outlook compose) links
--     (scrapers/genericurl/extract/calendarLinks.js). Until this runs, a
--     source that resolves through that tier fails recordSourceCheck's
--     update (its rows are still ingested).
--
-- Nothing in the web or mobile app reads event_sources, so this can be
-- applied at any time; apply it before `npm run seed-bookstore-sources --
-- --commit` and before the next genericurl scrape.

alter table public.event_sources
  add column if not exists fallback_category_hints text[] not null default '{}';

alter table public.event_sources
  drop constraint if exists event_sources_detection_tier_check;

alter table public.event_sources
  add constraint event_sources_detection_tier_check
    check (detection_tier in (
      'jsonld', 'microdata', 'embedded_state', 'platform_adapter',
      'calendar_links', 'llm_small', 'llm_large', 'none'
    ));
