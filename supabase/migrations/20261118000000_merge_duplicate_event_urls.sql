-- Same real-world event re-posted at a different URL is not a new event —
-- confirmed live on ICP's own site, which links some events at both
-- /events/<slug> and an equivalent /index.php/events/<slug> path. Both
-- variants carry an identical title/venue/start_time, but a different
-- source_url defeats insert_event's existing ON CONFLICT (source_url) DO
-- NOTHING guard, so each variant silently became its own row — and nothing
-- downstream suppressed the extra copy (recompute_duplicate_groups only
-- tags a cosmetic duplicate_group_id; recompute_can_display doesn't read
-- it), so both showed as live, independently-displayable events.
--
-- Fixed at the one place a duplicate like this can be prevented rather than
-- cleaned up after the fact: insert_event() itself now checks for an
-- existing row with the same venue + normalized_title + EXACT start_time
-- before ever reaching the source_url insert. A match folds the new
-- source_url onto the existing row's alternate_source_urls instead of
-- inserting a second row. Exact start_time (not just the same calendar day,
-- unlike recompute_duplicate_groups' looser cosmetic-tagging match) is
-- deliberate: a recurring listing's genuinely distinct occurrences (e.g. a
-- weekly class) always differ in start_time, so this can't accidentally
-- fold those together — only a literal re-post of the exact same instant
-- is treated as the same event.

alter table events add column alternate_source_urls text[] not null default '{}';

create or replace function insert_event(
  p_venue_id bigint,
  p_external_id text,
  p_title text,
  p_normalized_title text,
  p_description text,
  p_category text,
  p_tags text[],
  p_categories text[],
  p_sub_categories text[],
  p_search_text text,
  p_start_time timestamptz,
  p_end_time timestamptz,
  p_timezone text,
  p_recurrence_rule text,
  p_price_text text,
  p_is_free boolean,
  p_age_restriction text,
  p_ticket_url text,
  p_organizer_name text,
  p_image_url text,
  p_image_source_url text,
  p_image_credit text,
  p_image_license text,
  p_source_url text,
  p_source_name text,
  p_fetched_at timestamptz,
  p_review_status text,
  p_confidence_score real,
  p_notes text,
  p_submitted_by_user_id uuid default null
)
returns boolean
language plpgsql
as $$
declare
  v_inserted boolean;
  v_existing_id bigint;
begin
  -- Look for the same occurrence already stored under a different URL
  -- before ever touching the source_url uniqueness path below. Scoped to
  -- still-active rows (candidate/approved) — a rejected/expired row isn't a
  -- live duplicate to merge into.
  select id into v_existing_id
  from events
  where venue_id = p_venue_id
    and normalized_title = p_normalized_title
    and start_time = p_start_time
    and source_url <> p_source_url
    and review_status in ('candidate', 'approved')
    and p_normalized_title is not null
    and length(p_normalized_title) > 4
  order by id
  limit 1;

  if v_existing_id is not null then
    update events
    set alternate_source_urls = array_append(alternate_source_urls, p_source_url),
        last_verified_at = p_fetched_at
    where id = v_existing_id
      and not (p_source_url = any(alternate_source_urls));

    return false;
  end if;

  insert into events (
    venue_id, external_id, title, normalized_title, description, category, tags,
    categories, sub_categories, search_text,
    start_time, end_time, timezone, recurrence_rule,
    price_text, is_free, age_restriction,
    ticket_url, organizer_name,
    image_url, image_source_url, image_credit, image_license,
    source_url, source_name, source_fetched_at,
    review_status, confidence_score, notes, submitted_by_user_id
  ) values (
    p_venue_id, p_external_id, p_title, p_normalized_title, p_description, p_category, p_tags,
    p_categories, p_sub_categories, p_search_text,
    p_start_time, p_end_time, p_timezone, p_recurrence_rule,
    p_price_text, p_is_free, p_age_restriction,
    p_ticket_url, p_organizer_name,
    p_image_url, p_image_source_url, p_image_credit, p_image_license,
    p_source_url, p_source_name, p_fetched_at,
    p_review_status, p_confidence_score, p_notes, p_submitted_by_user_id
  )
  on conflict (source_url) do nothing;

  v_inserted := found;

  -- Refresh last_verified_at every time this source_url is seen again,
  -- whether this was a fresh insert or a re-scraped duplicate.
  update events set last_verified_at = p_fetched_at where source_url = p_source_url;

  return v_inserted;
end;
$$;

-- One-time backfill: fold already-existing same-event-different-url
-- duplicates (the exact condition insert_event now prevents going forward)
-- into a single canonical row, same matching key as above (venue +
-- normalized_title + exact start_time). Two separate statements, not
-- chained via one WITH — a data-modifying CTE only reliably runs when the
-- primary statement actually references it, and the DELETE below doesn't
-- need to.
with dup_groups as (
  select venue_id, normalized_title, start_time, min(id) as keep_id
  from events
  where review_status in ('candidate', 'approved')
    and normalized_title is not null
    and length(normalized_title) > 4
  group by venue_id, normalized_title, start_time
  having count(*) > 1
)
update events e
set alternate_source_urls = (
  select array_agg(distinct dup.source_url)
  from events dup
  where dup.venue_id = e.venue_id
    and dup.normalized_title = e.normalized_title
    and dup.start_time = e.start_time
    and dup.id <> e.id
)
from dup_groups g
where e.id = g.keep_id;

with dup_groups as (
  select venue_id, normalized_title, start_time, min(id) as keep_id
  from events
  where review_status in ('candidate', 'approved')
    and normalized_title is not null
    and length(normalized_title) > 4
  group by venue_id, normalized_title, start_time
  having count(*) > 1
)
delete from events e
using dup_groups g
where e.venue_id = g.venue_id
  and e.normalized_title = g.normalized_title
  and e.start_time = g.start_time
  and e.id <> g.keep_id;
