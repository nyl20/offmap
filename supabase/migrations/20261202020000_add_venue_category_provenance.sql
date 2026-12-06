-- Venue category provenance + lock, so a reviewed category stays fixed.
--
-- Problem: venue categories could only ever grow. upsert_venue() and
-- merge_venue_into() union every incoming category into the stored array,
-- so a boutique that hosted one "exhibition" became Visual Arts & Museums
-- permanently, and every hand fix (e.g.
-- 20261120010000_cleanup_craft_shop_miscategorization.sql, or the SEED
-- Brklyn / Resobox recategorizations of 2026-12-01) could be silently undone
-- by the next scrape or by db/backfill-categories.js.
--
-- This adds:
--   * primary_category      — which category represents the venue (pins,
--                             chips). Previously inferred from array order,
--                             which array_agg(distinct …) sorts alphabetically.
--   * categories_source     — 'auto' (classify.js rules), 'llm' (reviewed
--                             pipelines/reclassify-venues.js pass), 'manual'
--                             (pipelines/set-venue-category.js / hand SQL).
--   * categories_locked     — when true, upsert_venue / merge_venue_into
--                             leave categories, sub_categories and
--                             primary_category untouched.
--   * categories_reviewed_at
--   * venue_category_changes — audit log of every non-'auto' change, so an
--                             LLM run can be reverted row-for-row.

alter table venues
  add column if not exists primary_category text,
  add column if not exists categories_source text not null default 'auto',
  add column if not exists categories_locked boolean not null default false,
  add column if not exists categories_reviewed_at timestamptz;

alter table venues drop constraint if exists venues_primary_category_vocab;
alter table venues add constraint venues_primary_category_vocab check (
  primary_category is null or primary_category in (
    'Visual Arts & Museums', 'Shopping', 'Music', 'Nightlife', 'Arts & Crafts',
    'Arts & Performance', 'Outdoors & Nature', 'Community & Culture',
    'Talks & Education', 'Wellness', 'Fashion'
  )
);

alter table venues drop constraint if exists venues_categories_source_check;
alter table venues add constraint venues_categories_source_check
  check (categories_source in ('auto', 'llm', 'manual'));

create table if not exists venue_category_changes (
  id                 bigserial primary key,
  run_id             text not null,
  venue_id           bigint not null references venues(id) on delete cascade,
  source             text not null check (source in ('llm', 'manual', 'revert')),
  old_categories     text[] not null default '{}',
  new_categories     text[] not null default '{}',
  old_sub_categories text[] not null default '{}',
  new_sub_categories text[] not null default '{}',
  old_primary        text,
  new_primary        text,
  old_name           text,
  new_name           text,
  old_locked         boolean,
  old_source         text,
  confidence         real,
  evidence_quote     text,
  reason             text,
  created_at         timestamptz not null default now()
);
create index if not exists venue_category_changes_run_idx on venue_category_changes (run_id);
create index if not exists venue_category_changes_venue_idx on venue_category_changes (venue_id);
alter table venue_category_changes enable row level security; -- service_role only

-- ---------------------------------------------------------------------------
-- upsert_venue: identical to 20261128000000_fix_upsert_venue_suspect_null_propagation.sql
-- except the categories/sub_categories lines, which now keep the stored
-- values when the venue is locked. Same 20-argument signature, so CREATE OR
-- REPLACE replaces rather than overloads.
-- ---------------------------------------------------------------------------
create or replace function upsert_venue(
  p_name text,
  p_address text,
  p_address_line text,
  p_city text,
  p_region text,
  p_postal_code text,
  p_country text,
  p_normalized_venue_name text,
  p_venue_opening_hours text,
  p_categories text[],
  p_sub_categories text[],
  p_lat double precision,
  p_lng double precision,
  p_geocode_provider text,
  p_geocode_confidence real,
  p_submitted_by_user_id uuid default null,
  p_website_url text default null,
  p_image_url text default null,
  p_description text default null,
  p_market text default 'nyc'
)
returns bigint
language plpgsql
as $$
declare
  v_id bigint;
  v_location geography(point, 4326);
  v_is_suspect boolean;
begin
  if p_lat is not null and p_lng is not null then
    v_location := st_setsrid(st_makepoint(p_lng, p_lat), 4326)::geography;
  end if;

  v_is_suspect := coalesce(
    p_geocode_provider = 'OpenStreetMap'
    and cardinality(p_categories) = 1
    and p_categories && array['Arts & Crafts', 'Shopping']::text[]
    and coalesce(array_length(p_sub_categories, 1), 0) = 0,
    false
  );

  insert into venues (
    name, address, address_line, city, region, postal_code, country,
    normalized_venue_name, venue_opening_hours, categories, sub_categories,
    location, geocode_provider, geocode_confidence, geocoded_at,
    is_source_suspect, submitted_by_user_id,
    website_url, image_url, description, market
  ) values (
    p_name, p_address, p_address_line, p_city, p_region, p_postal_code, p_country,
    p_normalized_venue_name, p_venue_opening_hours, p_categories, p_sub_categories,
    v_location,
    case when v_location is not null then p_geocode_provider end,
    case when v_location is not null then p_geocode_confidence end,
    case when v_location is not null then now() end,
    v_is_suspect, p_submitted_by_user_id,
    p_website_url, p_image_url, p_description, p_market
  )
  on conflict (lower(trim(name)), lower(regexp_replace(trim(address), '\s+', ' ', 'g'))) do update set
    address_line          = coalesce(venues.address_line, excluded.address_line),
    city                  = coalesce(venues.city, excluded.city),
    region                = coalesce(venues.region, excluded.region),
    postal_code           = coalesce(venues.postal_code, excluded.postal_code),
    country               = coalesce(venues.country, excluded.country),
    normalized_venue_name = coalesce(venues.normalized_venue_name, excluded.normalized_venue_name),
    venue_opening_hours   = coalesce(venues.venue_opening_hours, excluded.venue_opening_hours),
    categories            = case when venues.categories_locked then venues.categories
                              else coalesce((select array_agg(distinct c) from unnest(venues.categories || excluded.categories) c), '{}') end,
    sub_categories        = case when venues.categories_locked then venues.sub_categories
                              else coalesce((select array_agg(distinct c) from unnest(venues.sub_categories || excluded.sub_categories) c), '{}') end,
    location              = coalesce(venues.location, excluded.location),
    geocode_provider      = coalesce(venues.geocode_provider, excluded.geocode_provider),
    geocode_confidence    = coalesce(venues.geocode_confidence, excluded.geocode_confidence),
    geocoded_at           = coalesce(venues.geocoded_at, excluded.geocoded_at),
    submitted_by_user_id  = coalesce(venues.submitted_by_user_id, excluded.submitted_by_user_id),
    website_url           = coalesce(venues.website_url, excluded.website_url),
    image_url             = coalesce(venues.image_url, excluded.image_url),
    description           = coalesce(venues.description, excluded.description),
    -- market is deliberately NOT updated on conflict: set once at first
    -- insert, never changed by a later conflicting upsert.
    is_source_suspect     = venues.is_source_suspect or coalesce(
      excluded.geocode_provider = 'OpenStreetMap'
      and cardinality(excluded.categories) = 1
      and excluded.categories && array['Arts & Crafts', 'Shopping']::text[]
      and coalesce(array_length(excluded.sub_categories, 1), 0) = 0,
      false
    )
  returning id into v_id;

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- merge_venue_into: identical to 20261006000000_add_dynamic_venue_permanence.sql
-- except categories. A locked side wins outright (winner first); only when
-- neither is locked do the arrays union as before.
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
    categories_locked      = w.categories_locked or l.categories_locked
  from venues l
  where w.id = p_winner_id and l.id = p_loser_id;

  delete from venues where id = p_loser_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Lock every venue whose categories a human has already verified.
-- ---------------------------------------------------------------------------
update venues set primary_category = 'Shopping', categories_source = 'manual',
  categories_locked = true, categories_reviewed_at = now()
where id = 4030;   -- SEED Brklyn: boutique + cafe (2026-12-01)

update venues set primary_category = 'Arts & Crafts', categories_source = 'manual',
  categories_locked = true, categories_reviewed_at = now()
where id = 6235;   -- Resobox: Japanese craft workshop studio (2026-12-01)

update venues set primary_category = 'Arts & Crafts', categories_source = 'manual',
  categories_locked = true, categories_reviewed_at = now()
where id = 4531;   -- Mud Genius (20261120010000)

update venues set categories_source = 'manual', categories_locked = true, categories_reviewed_at = now()
where id in (4661, 5647, 6108, 6109, 6262, 6666);  -- food/retail, categories cleared on purpose (20261120010000)

select recompute_venue_can_display();
