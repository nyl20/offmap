-- ---------------------------------------------------------------------------
-- "Event host only" venues.
--
-- Until now is_permanent carried two meanings at once:
--   1. a stable location whose events are allowed to display
--      (venue_display_ok passes permanent venues without rich metadata), and
--   2. a browsable destination (getVenues lists every permanent venue as a
--      place on the map/homepage/search/category filters, and it gets a
--      /venue/[id] page).
--
-- Libraries, rec/community/senior centers, school gyms, health centers,
-- generic rooms ("Dance Room", "Multi-Use Room B"), areas ("Manhattan") and
-- bare addresses ("353 W 48th St") need (1) but not (2): a Shape Up NYC yoga
-- class at Queens Public Library – Richmond Hill is a real Wellness event,
-- but the library is not a Wellness destination. Because venue categories
-- are the union of every hosted event's categories, these were showing up
-- under Wellness > Active as places.
--
-- is_host_only separates the two: a host-only venue keeps is_permanent (so
-- its events keep displaying and it isn't orphan-purged), but the web app
-- excludes it from place lists and the venue page.
--
-- host_only_locked mirrors categories_locked: once a human sets the value
-- (pipelines/set-venue-host-only.js), the name rule never touches that row
-- again — e.g. to keep NYPL's Schwarzman Building or the NYC LGBT Community
-- Center listed as real places despite matching the library/center rule.
-- ---------------------------------------------------------------------------

alter table venues
  add column if not exists is_host_only     boolean not null default false,
  add column if not exists host_only_locked boolean not null default false;

-- ---------------------------------------------------------------------------
-- The name rule. Single source of truth — the JS side only calls the RPC.
-- Postgres ARE regex: \m / \M are word start / end (NOT \b, which is a
-- backspace in Postgres — see the note on recompute_venue_permanence below).
--
-- Deliberately NOT matched (real-venue false positives):
--   pool    — Union Pool is a live-music venue
--   church  — Trinity Church is a historic destination
--   hall    — Music Hall of Williamsburg, Hall des Lumières
--   studio  — real studios are exactly what Wellness/Arts should list
--   name = neighborhood — Governors Island / Bushwick were kept on purpose
-- ---------------------------------------------------------------------------
create or replace function venue_host_only_name_match(p_name text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(
    -- public library branches. Not a bare "library": that also hits The Morgan
    -- Library & Museum, Library Street Collective (gallery), Library Bookstore.
    p_name ~* '\m(public|branch) librar(y|ies)\M'
    or p_name ~* '\m(NYPL|BPL|QPL)\M'
    -- schools: "P.S. 361", "P.S./I.S. 109", "I.S. 52", "J.H.S. 22", high/middle/elementary school
    or p_name ~* '^(P\.?\s?S\.?|I\.?\s?S\.?|M\.?\s?S\.?|J\.?\s?H\.?\s?S\.?)(\s?/\s?(I\.?\s?S\.?|M\.?\s?S\.?))?\s*\d'
    or p_name ~* '\m(high|middle|elementary) school\M'
    -- municipal / social-service centers
    or p_name ~* '\m(community|rec(reation)?|senior|enrichment|play) cent(er|re)\M'
    or p_name ~* '\m(field|park) house\M'
    or p_name ~* '\mbeacon\M'
    or p_name ~* '\mdepartment of health\M'
    or p_name ~* '\mhealth (action )?cent(er|re)\M'
    -- generic rooms / sub-areas inside a facility (whole-name, anchored)
    or p_name ~* '^(multi-?use|multipurpose|dance|game|fitness|spin|arts and crafts|community|conference|meeting|activity|weight|exercise|rock climbing wall|golden age)\s+(room|classroom)\M'
    or p_name ~* '^(gymnasium|ballroom|auditorium|play area|lawn area|athletic (courts?|fields?)|basketball courts?|ballfield\s*\d+)\M'
    -- an area standing in for a venue (Luma "Manhattan", "New York")
    or lower(trim(p_name)) in ('manhattan', 'brooklyn', 'queens', 'bronx', 'the bronx', 'staten island',
                               'new york', 'new york city', 'nyc', 'lower manhattan', 'detroit')
    -- a bare street address standing in for a venue
    or p_name ~* '^\d[\d-]*\s+.*\m(st|street|ave|avenue|blvd|boulevard|rd|road|pl|place)\M\.?$'
    or p_name ~* '^.+\mand\M\s+\d+(st|nd|rd|th)\s+street$'
    -- a street intersection ("West 218th Street and Indian Road")
    or p_name ~* '^.+\m(street|st|avenue|ave|road|rd|boulevard|blvd|place|pl|drive|dr)\M\.?\s+(and|&)\s+.+$',
    false);
$$;

revoke execute on function venue_host_only_name_match(text) from public;
grant execute on function venue_host_only_name_match(text) to service_role;

-- ---------------------------------------------------------------------------
-- Applies the name rule to every unlocked venue. Two-way: a venue renamed
-- out of the rule (e.g. a "Dance Room" repointed to its real name) is
-- un-flagged again. p_dry_run=true (the default) changes nothing and just
-- returns what would change — run that first and review it.
-- ---------------------------------------------------------------------------
create or replace function recompute_venue_host_only(p_dry_run boolean default true)
returns table (id bigint, name text, is_permanent boolean, can_display boolean, was_host_only boolean, now_host_only boolean)
language plpgsql
set search_path = public
as $$
begin
  if p_dry_run then
    return query
      select v.id, v.name, v.is_permanent, v.can_display, v.is_host_only, not v.is_host_only
      from venues v
      where not v.host_only_locked
        and v.is_host_only is distinct from venue_host_only_name_match(v.name)
      order by v.name, v.id;
  else
    return query
      with changed as (
        update venues v set is_host_only = not v.is_host_only
        where not v.host_only_locked
          and v.is_host_only is distinct from venue_host_only_name_match(v.name)
        returning v.id, v.name, v.is_permanent, v.can_display, v.is_host_only
      )
      select c.id, c.name, c.is_permanent, c.can_display, not c.is_host_only, c.is_host_only
      from changed c
      order by c.name, c.id;
  end if;
end;
$$;

revoke execute on function recompute_venue_host_only(boolean) from public;
grant execute on function recompute_venue_host_only(boolean) to service_role;

-- ---------------------------------------------------------------------------
-- recompute_venue_permanence: drop the community/rec/senior-center name cap.
--
-- That cap (20261006000000) existed to keep generic municipal centers out of
-- the places list — is_host_only now does that job without the side effect
-- of hiding their events (a non-permanent venue needs address + description/
-- image/website to pass venue_display_ok, which NYC Parks rec centers never
-- have). It was also written with \b, which Postgres regex treats as a
-- backspace rather than a word boundary, so it likely never matched anyway.
-- Everything else is unchanged.
-- ---------------------------------------------------------------------------
create or replace function recompute_venue_permanence(p_threshold integer default 2)
returns integer
language sql
as $$
  with updated as (
    update venues v set is_permanent = true
    where not v.is_permanent
      and not v.is_source_suspect
      and not (v.neighborhood is not null and lower(trim(v.name)) = lower(trim(v.neighborhood)))
      and (v.lifetime_event_count >= p_threshold or v.had_recurring_event)
    returning v.id
  )
  select count(*)::integer from updated;
$$;

revoke execute on function recompute_venue_permanence(integer) from public;
grant execute on function recompute_venue_permanence(integer) to service_role;

-- ---------------------------------------------------------------------------
-- merge_venue_into: identical to 20261202020000_add_venue_category_provenance
-- plus the two host-only columns. A locked side's choice wins (winner first);
-- otherwise the winner keeps its own flag and the next
-- recompute_venue_host_only() re-derives it from the winner's name.
-- ---------------------------------------------------------------------------
create or replace function merge_venue_into(p_winner_id bigint, p_loser_id bigint)
returns void
language plpgsql
as $$
begin
  update events set venue_id = p_winner_id where venue_id = p_loser_id;

  update venues w set
    address_line          = coalesce(w.address_line, l.address_line),
    city                   = coalesce(w.city, l.city),
    region                 = coalesce(w.region, l.region),
    postal_code            = coalesce(w.postal_code, l.postal_code),
    neighborhood           = coalesce(w.neighborhood, l.neighborhood),
    venue_opening_hours    = coalesce(w.venue_opening_hours, l.venue_opening_hours),
    description            = coalesce(w.description, l.description),
    phone                  = coalesce(w.phone, l.phone),
    image_url              = coalesce(w.image_url, l.image_url),
    website_url            = coalesce(w.website_url, l.website_url),
    location               = coalesce(w.location, l.location),
    geocode_provider       = coalesce(w.geocode_provider, l.geocode_provider),
    geocode_confidence     = coalesce(w.geocode_confidence, l.geocode_confidence),
    geocoded_at            = coalesce(w.geocoded_at, l.geocoded_at),
    is_permanent           = w.is_permanent or l.is_permanent,
    is_source_suspect      = w.is_source_suspect or l.is_source_suspect,
    lifetime_event_count   = w.lifetime_event_count + l.lifetime_event_count,
    had_recurring_event    = w.had_recurring_event or l.had_recurring_event,
    categories             = case
                               when w.categories_locked then w.categories
                               when l.categories_locked then l.categories
                               else coalesce((select array_agg(distinct c) from unnest(w.categories || l.categories) c), '{}') end,
    sub_categories         = case
                               when w.categories_locked then w.sub_categories
                               when l.categories_locked then l.sub_categories
                               else coalesce((select array_agg(distinct c) from unnest(w.sub_categories || l.sub_categories) c), '{}') end,
    primary_category       = case
                               when w.categories_locked then w.primary_category
                               when l.categories_locked then l.primary_category
                               else coalesce(w.primary_category, l.primary_category) end,
    categories_source      = case
                               when w.categories_locked then w.categories_source
                               when l.categories_locked then l.categories_source
                               else w.categories_source end,
    categories_reviewed_at = greatest(w.categories_reviewed_at, l.categories_reviewed_at),
    categories_locked      = w.categories_locked or l.categories_locked,
    is_host_only           = case
                               when w.host_only_locked then w.is_host_only
                               when l.host_only_locked then l.is_host_only
                               else w.is_host_only end,
    host_only_locked       = w.host_only_locked or l.host_only_locked
  from venues l
  where w.id = p_winner_id and l.id = p_loser_id;

  delete from venues where id = p_loser_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Real destinations the name rule catches — reviewed 2026-12-06 against the
-- full venues table. Locked as places so the rule never flags them.
-- ---------------------------------------------------------------------------
update venues set is_host_only = false, host_only_locked = true
where id in (
  36182,  -- New York Public Library for the Performing Arts (Lincoln Center)
  56465,  -- Schomburg Center for Research in Black Culture
  50955,  -- Main | Detroit Public Library (landmark building)
  42143,  -- Stand4 Gallery and Community Center (gallery)
  51463   -- Friends of the Warren Public Library (used bookstore)
);

-- ---------------------------------------------------------------------------
-- After applying: preview what the rule would flag, review it, then lock any
-- other real destinations it wrongly catches (pipelines/set-venue-host-only.js
-- --ids ... --host-only false) BEFORE running it for real:
--
--   select * from recompute_venue_host_only(true);    -- preview
--   select * from recompute_venue_host_only(false);   -- apply
--
-- The ingestion runner calls the apply form every run after this, so new
-- venues are flagged automatically.
-- ---------------------------------------------------------------------------
