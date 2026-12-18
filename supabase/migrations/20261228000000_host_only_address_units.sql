-- Host-only name rule: also catch street addresses with a unit/suite/floor.
--
-- 2026-12-15 audit: event venues named only by their address plus a unit
-- ("476 Jefferson St #307", "1009 Drouillard Rd #2", "20245 W 12 Mile Rd ste
-- 259", "17940 Farmington Rd suite 302 15") were promoted to public places,
-- because the bare-address clause only matched names ENDING in the street
-- type. They're event locations, not destinations: their events keep
-- showing, the address just isn't a green "place" pin.
--
-- Same function as 20261212000000_add_venue_host_only.sql plus one clause.
-- venue_host_only_target() (20261220) calls it, so recompute picks it up.
-- After applying, preview and apply with:
--   select * from recompute_venue_host_only(true);   -- dry run
--   select * from recompute_venue_host_only(false);  -- apply
-- (or wait for the next scrape: the runner calls it at the tail).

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
    -- a street address with a unit ("476 Jefferson St #307", "20245 W 12 Mile
    -- Rd ste 259", "134 W 26th St 12th floor") — 2026-12-15. A bare number +
    -- name ("125 Newbury", "303 Gallery") is left alone: galleries use those.
    or p_name ~* '^\d[\d-]*\s+.*\m(st|street|ave|avenue|blvd|boulevard|rd|road|pl|place|dr|drive|ln|lane|hwy|highway|pkwy|parkway|ct|court)\M\.?\s*,?\s*(#\s*[\w-]+|(ste|suite|unit|apt|fl|floor|rm|room)\.?\s*#?\s*[\w-]+|[\w-]+\s+(fl|floor))(\s+[\w-]+)*\s*$'
    -- a street intersection ("West 218th Street and Indian Road")
    or p_name ~* '^.+\m(street|st|avenue|ave|road|rd|boulevard|blvd|place|pl|drive|dr)\M\.?\s+(and|&)\s+.+$',
    false);
$$;

revoke execute on function venue_host_only_name_match(text) from public;
grant execute on function venue_host_only_name_match(text) to service_role;
