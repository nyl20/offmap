-- Completeness score: stop requiring ticket_url to differ from source_url.
--
-- The original signal (20260626100000_add_completeness_score.sql) only
-- counted a ticket link that was *distinct* from source_url. No scraper
-- supplies one — insert_event defaults ticket_url to source_url — so on
-- 2026-12-01 that signal was 0% for every source and 7/8 = 0.875 was the
-- highest score anything could reach. Linking to the event's own page when
-- there's no separate ticket page is acceptable; the web CTA already
-- reflects the difference (packages/shared/src/types.ts nulls ticketUrl when
-- it equals source_url, so getEventCtaLabel shows "View Event" rather than
-- "Buy Tickets"/"RSVP").
--
-- Signal is now: a usable link exists (ticket_url, else source_url).
-- Safe to apply any time — no column changes, nothing in the apps reads
-- this function.

create or replace function recompute_completeness_scores()
returns integer
language sql
as $$
  with updated as (
    update events e set completeness_score = (
      (case when coalesce(trim(e.title), '') <> '' then 1 else 0 end) +
      (case when e.start_time is not null then 1 else 0 end) +
      (case when v.location is not null then 1 else 0 end) +
      (case when coalesce(trim(coalesce(e.ticket_url, e.source_url)), '') <> '' then 1 else 0 end) +
      (case when coalesce(trim(e.source_url), '') <> '' then 1 else 0 end) +
      (case when coalesce(array_length(e.categories, 1), 0) > 0 then 1 else 0 end) +
      (case when coalesce(array_length(e.tags, 1), 0) > 0 then 1 else 0 end) +
      (case when coalesce(trim(e.source_name), '') <> '' then 1 else 0 end)
    )::real / 8
    from venues v
    where v.id = e.venue_id
    returning e.id
  )
  select count(*)::integer from updated;
$$;

revoke execute on function recompute_completeness_scores from public;
grant execute on function recompute_completeness_scores to service_role;

-- Rescore everything now rather than waiting for the next full scrape run.
do $$ begin perform recompute_completeness_scores(); end $$;
