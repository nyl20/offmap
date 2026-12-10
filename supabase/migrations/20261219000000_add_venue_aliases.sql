-- Venue aliases: a (name, address) a source uses for a venue we already have
-- under another row. upsert_venue matches on exact (name, address), so after
-- two rows are merged, the next scrape of the losing source recreated the
-- loser ("Strand Book Store" beside "Strand Bookstore") and it went back into
-- venue_duplicate_candidates. db/funnel.js upsertVenue() looks a row's
-- (name, address) up here first and, on a hit, upserts under the surviving
-- venue's own name/address instead.
--
-- Keys use the same normalization as upsert_venue's ON CONFLICT target:
-- lower(trim(name)), lower(regexp_replace(trim(address), '\s+', ' ', 'g')).
-- Seeded with the 2026-12-10 duplicate review
-- (pipelines/resolve-venue-duplicates-2026-12-10.js).

create table if not exists venue_aliases (
  name_key     text   not null,
  address_key  text   not null,
  venue_id     bigint not null references venues(id) on delete cascade,
  created_at   timestamptz not null default now(),
  note         text,
  primary key (name_key, address_key)
);

alter table venue_aliases enable row level security;
revoke all on venue_aliases from anon, authenticated;

insert into venue_aliases (name_key, address_key, venue_id, note)
select lower(trim(a.name)), lower(regexp_replace(trim(a.address), '\s+', ' ', 'g')), a.venue_id, 'duplicate review 2026-12-10'
from (values
  ('Elsewhere - The Hall', '599 Johnson Avenue, Brooklyn, NY 11237', 27067),
  ('Elsewhere - Zone One', '599 Johnson Avenue, Brooklyn, NY 11237', 27067),
  ('Lorimoto Gallery', '16-23 Hancock Street, Ridgewood, NY', 3943),
  ('Angel Orensanz', '172 Norfolk St., New York City, NY 10002', 5839),
  ('Pier 36', '299 South Street, New York, NY 10002', 42708),
  ('Everything Goes Book Cafe', '208 Bay Street, Staten Island, NY', 47709),
  ('Harbor', '621 West 46th St., New York, NY, 10036, USA', 27026),
  ('Motte & Bailey Booksellers', '208 North Fourth Avenue', 51413),
  ('Vesper Books And Wine', '5001 Grand River Ave, Detroit, MI 48208', 51339),
  ('Annex Gallery at 333 Midland', '333 Midland Street, Highland Park, MI 48203', 51265),
  ('The Wright Museum of African American History', '315 E. Warren Ave, Detroit, MI 48201', 51331),
  ('Mad Radio', '395 Wythe Ave, Brooklyn, NY 11249', 38247),
  ('The Onyx Room at House of Yes', '8 Wyckoff Avenue, Brooklyn NY 11237', 36957),
  ('TBA - Detroit MI USA', 'Detroit, MI', 50931),
  ('99 Scott', '99 Scott Avenue, Brooklyn, NY 11237', 41144),
  ('UrbanGlass', '647 Fulton St, Brooklyn, NY 11217', 6170),
  ('Scarab Club, Farnsworth Street, Detroit, MI, USA', '217 Farnsworth Street, Detroit, MI 48202', 51368),
  ('Aretha''s Jazz Cafe - Located in the Music Hall', '350 Madison Street, Detroit, MI 48226', 56606),
  ('Snug Harbor', '1000 Richmond Terrace, Staten Island, Staten Island, NY', 39142),
  ('MoCADA', '10 Lafayette Avenue, Brooklyn, NY 11217', 4215),
  ('Rizzoli Bookstore', '1133 Broadway, New York, NY 10010', 5828),
  ('Lisson', '504 West 24th Street, New York, NY 10011', 4071),
  ('Gilly''s Rooftop Detroit', '1550 Woodward Ave, Detroit, MI 48226', 59567),
  ('Gilly''s Clubhouse', '1550 Woodward Avenue, Detroit, MI 48226', 59567),
  ('Brooklyn Public Library - Flatbush Branch', 'Flatbush Avenue, Brooklyn, NY 11226', 39048),
  ('The Bernie Wohl Center at Goddard Riverside', '647 Columbus Ave, New York, NY 10025', 4663),
  ('Arts On Site NYC, Inc.', '12 Saint Marks Place, New York, NY 10003', 6439),
  ('Ripley- Grier Casting Studios', '520 8th Ave, New York, NY 10018', 60691),
  ('Strand Book Store', '828 Broadway, New York, NY 10003', 5491),
  ('Detroit Institute of Art', '5200 Woodward Ave, Detroit, MI 48243', 51253),
  ('6221 Merriman Rd, Garden City, MI 48135-1950, United States', '6221 Merriman Rd, Garden City, MI 48135', 56605),
  ('Near Herald Square, Address in email confirmation additional info section', 'herald square, New York, NY 10001', 59612),
  ('The Congregation Detroit', '9321 Rosa Parks Blvd, Detroit, MI 48206', 51814),
  ('Bryant Park', '40th and 42nd Streets & Fifth and Sixth Avenues, New York, NY 10018', 1254),
  ('Eden', '20 West 36th Street, New York, NY 10018', 39772),
  ('Night Club 101', '101 Avenue A, New York, NY 10009', 39693),
  ('The Rectory Detroit', '1920 Atkinson Street, Detroit, MI 48206', 67406),
  ('TBA - LOOSIE’S (145 Bowery New York, NY 10002)', 'New York, NY', 50607),
  ('T V Lounge', '2548 Grand River Avenue, Detroit, MI 48201', 50995),
  ('Tangent Gallery & Hastings Street Ballroom', '715 East Milwaukee Avenue, Detroit, MI 48202', 50994),
  ('The Metropolitan Museum of Art', '1000 5th Ave, New York, NY 10028, USA', 55799),
  ('166 Crosby St 11th floor', '166 Crosby St 11th floor, New York, NY 10012, USA', 56500),
  ('Radegast Hall', '113 N 3rd St, Brooklyn, NY 11249', 69660),
  ('Michigan Central Station East Entrance', '2001 15th Street, Detroit, MI 48216', 69609),
  ('Bryant Park Lawn', 'Between 5 and 6 Aves., W. 40 St. and W. 42 St., Manhattan, NY', 1254),
  ('MoCADA  Culture Lab II', '10 Lafayette Avenue, Brooklyn', 4215),
  ('TBA - Loosie’s (145 Bowery New York, NY)', 'New York, NY', 50607)
) as a(name, address, venue_id)
where exists (select 1 from venues v where v.id = a.venue_id)
on conflict (name_key, address_key) do update set venue_id = excluded.venue_id;
