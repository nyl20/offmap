-- Permanently closed venues (2026-12-08).
--
-- Until now the only way to take a closed shop off the map was to delete it
-- (OSM still lists it, so the next local-spots run recreates it) or to set
-- is_source_suspect (sticky, but it means "bad source data", not "closed").
-- This adds a real closed state:
--
--   venues.permanently_closed_at  set = closed. venue_display_ok() hides the
--                                 venue (and so its events). upsert_venue
--                                 never writes these columns, so a re-scrape
--                                 matches the same row and it stays closed.
--   venues.closure_source         who decided: 'manual' (set-venue-closed CLI),
--                                 later 'google_places' (see
--                                 docs/google-places-plan.md).
--   venues.closure_note           free text, e.g. the site's closing notice.
--   venues.closure_checked_at     last time audit-venue-closures looked at the
--                                 venue's website. Re-checked after 90 days.
--
--   venue_closure_flags           review queue written by audit-venue-closures
--                                 (closed wording, dead site, hijacked/parked
--                                 domain). Website signals never close a venue
--                                 on their own: a person confirms with
--                                 `npm run set-venue-closed`. Open
--                                 domain_hijacked/domain_parked flags also
--                                 block that domain from being re-attached to
--                                 any venue by the funnel (db/blocked-websites.js).
--
-- No other pending migration redefines venue_display_ok; this can run in any
-- order relative to 20261217000000 (which redefines upsert_venue but does not
-- touch the closure columns).

alter table venues
  add column if not exists permanently_closed_at timestamptz,
  add column if not exists closure_source        text,
  add column if not exists closure_note          text,
  add column if not exists closure_checked_at    timestamptz;

create table if not exists venue_closure_flags (
  id          bigint generated always as identity primary key,
  venue_id    bigint not null references venues(id) on delete cascade,
  signal      text   not null check (signal in (
                'closed_text',      -- site says the place closed
                'website_dead',     -- domain doesn't resolve / root page 404, 409, 410
                'domain_hijacked',  -- domain now serves casino/slot/betting spam
                'domain_parked',    -- domain is for sale / parked
                'website_mismatch'  -- site now belongs to someone else
              )),
  detail      text,
  url         text,
  status      text   not null default 'open' check (status in ('open', 'confirmed', 'dismissed')),
  detected_at timestamptz not null default now(),
  resolved_at timestamptz
);

create unique index if not exists venue_closure_flags_one_open
  on venue_closure_flags (venue_id, signal) where status = 'open';
create index if not exists venue_closure_flags_status on venue_closure_flags (status);

-- Service role only (pipelines). No policies = no anon/authenticated access.
alter table venue_closure_flags enable row level security;

-- Same body as 20261206000000_add_organizers.sql plus the closed check.
create or replace function venue_display_ok(v venues)
returns boolean
language sql
stable
set search_path = public
as $$
  select
    v.location is not null
    and v.permanently_closed_at is null
    and coalesce(array_length(v.categories, 1), 0) > 0
    and (
      v.is_permanent
      or (
        coalesce(trim(v.address_line), '') <> ''
        and coalesce(trim(v.city), '') <> ''
        and (
          coalesce(trim(v.description), '') <> ''
          or coalesce(trim(v.image_url), '') <> ''
          or coalesce(trim(v.website_url), '') <> ''
          or exists (
            select 1 from events e
            where e.venue_id = v.id
              and e.organizer_id is not null
              and e.review_status in ('candidate', 'approved')
          )
        )
      )
    )
    and not v.is_source_suspect
    and not (
      v.geocode_provider = 'OpenStreetMap'
      and cardinality(v.categories) = 1
      and v.categories && array['Arts & Crafts', 'Shopping']::text[]
      and coalesce(array_length(v.sub_categories, 1), 0) = 0
    );
$$;

-- Backfill: the venues closed by hand on 2026-12-08. They were hidden with
-- is_source_suspect as a stopgap (all had it false before), so move them to
-- the real flag and clear the stopgap.
update venues v set
  permanently_closed_at = now(),
  closure_source        = 'manual',
  closure_note          = c.note,
  is_source_suspect     = false
from (values
  (51189::bigint, 'Record shop closed; OSM node 7836219021 still tagged shop=music (unedited since 2020). Domain no longer points at the store.'),
  (4017,  'Site: "The Pop Gallery Has Closed Its Physical Location", online only.'),
  (3987,  'Site: "HB381 has closed. Please visit Hostler Burrows".'),
  (4139,  'Site: "we have closed the gallery at the end of July 2024".'),
  (4322,  'Site: outdoor mural project 2015-2018, archive only.'),
  (6055,  'Site: "Thank you for 13 years of OyGoodness!"'),
  (6236,  'Site: "After fourteen years ... Berl''s has closed its doors".')
) as c(id, note)
where v.id = c.id;

-- Seed the review queue with the hijacked domains found the same day. Their
-- website_url/logo/spam description were already cleared; these open flags
-- keep the funnel from re-attaching the domains on the next scrape.
insert into venue_closure_flags (venue_id, signal, detail, url)
select h.venue_id, 'domain_hijacked', h.detail, h.url
from (values
  (3931::bigint, 'Title: Xoilac TV (football streaming spam)', 'https://conartistnyc.com'),
  (4012,  'Title: Royal Reels Casino',                          'https://fortnight.institute'),
  (3942,  'Title: SLOT5000',                                    'https://skartspace.com'),
  (4089,  'Title: williamhill betting',                         'https://www.artcapitalgain.com'),
  (4160,  'Title: GACORBOS88 slots',                            'https://www.paceafricanart.com/'),
  (5977,  'Title: Garuda138 slots',                             'https://thebasebk.org/'),
  (51210, 'Title: 8XBET',                                       'https://wgprmuseum.org/')
) as h(venue_id, detail, url)
where exists (select 1 from venues where id = h.venue_id)
on conflict do nothing;

select recompute_venue_can_display();
select recompute_can_display();
