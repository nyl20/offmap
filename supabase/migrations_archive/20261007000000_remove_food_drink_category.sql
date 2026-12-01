-- Removes "Food & Drink" from the controlled category vocabulary.
-- Eating/drinking alone isn't a reason to surface a place in this app — a
-- bar hosting a book club is found under Talks & Education (the book club
-- is the real draw); a bar/restaurant event with no hook beyond
-- tasting/happy hour/brunch/supper club now gets no category at all, which
-- is the intended outcome. See data/ingestion/scrapers/classify.js's doc
-- comment for the matching classification-rule change.
--
-- A farmers market keeps its Shopping categorization (buying from stalls is
-- still a real activity) — only the Food & Drink half of that dual tag is
-- dropped.

-- Existing data first — the CHECK constraint below will reject any row
-- still carrying 'Food & Drink' once added, so strip it before recreating
-- the constraint, not after.
update events set categories = array_remove(categories, 'Food & Drink')
where categories @> array['Food & Drink']::text[];

update venues set categories = array_remove(categories, 'Food & Drink')
where categories @> array['Food & Drink']::text[];

alter table events  drop constraint events_categories_vocab;
alter table venues drop constraint venues_categories_vocab;

alter table events add constraint events_categories_vocab check (
  categories <@ array[
    'Music', 'Nightlife', 'Visual Arts & Museums', 'Arts & Crafts',
    'Arts & Performance', 'Outdoors & Nature',
    'Community & Culture', 'Talks & Education', 'Wellness', 'Fashion', 'Shopping'
  ]::text[]
);

alter table venues add constraint venues_categories_vocab check (
  categories <@ array[
    'Music', 'Nightlife', 'Visual Arts & Museums', 'Arts & Crafts',
    'Arts & Performance', 'Outdoors & Nature',
    'Community & Culture', 'Talks & Education', 'Wellness', 'Fashion', 'Shopping'
  ]::text[]
);

-- A venue/event that just lost its only category needs can_display
-- recomputed immediately — both functions already require a non-empty
-- categories array, so this is what actually hides a now-uncategorized
-- pure-food venue (and, transitively, its events) rather than waiting for
-- the next scrape cycle.
select recompute_venue_can_display();
select recompute_can_display();
