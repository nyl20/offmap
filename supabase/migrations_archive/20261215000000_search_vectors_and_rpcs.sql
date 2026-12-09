-- Flexible search (2026-12-06): plurals, synonyms, typos.
--
-- Before this, Home's place search was `name ilike '%q%'`, so "libraries"
-- never found "… Library", and no search looked at categories at all.
--
--   * venues.search_vector — English-stemmed, weighted document
--     (A name, B categories + sub-categories, C neighborhood + city,
--     D description),
--     kept current by a trigger. The stemmer makes library/libraries,
--     gallery/galleries, museum/museums the same word. A trigger rather than
--     a generated column because array_to_string isn't immutable.
--
--   * search_venues / search_events — take the query already split into
--     units by expandQuery() in packages/shared/src/search.ts:
--       p_units = [{ "text": "old clothes",
--                    "terms": ["thrift", "vintage", ...],
--                    "categories": [...], "subCategories": ["Second-Hand", ...] }, ...]
--     A row must satisfy EVERY unit; a unit is satisfied by its own words,
--     any synonym term, an overlapping category / sub-category, or (venues
--     only, units of 5+ letters) a trigram near-miss on the name, so
--     "musuem" still finds museums. pg_trgm is already installed
--     (20260802000000_add_venue_cross_name_dedup.sql).
--     Ranking: literal name/title hit first, then rows every unit matched as
--     text, then category / typo matches. Both are SECURITY INVOKER, so the
--     existing public-read RLS (can_display) applies exactly as it does to
--     the table queries they replace. They return the table type, so the
--     client keeps PostgREST embedding: .rpc(...).select('…, venues!inner(…)').
--
-- Keeps today's filters: places are is_permanent and not is_host_only
-- (library branches stay out of Places); events are upcoming only. Events at
-- host-only venues still match on the venue name inside events.search_text.
--
-- Apply BEFORE deploying the web app that calls these RPCs.

-- ── venues.search_vector ───────────────────────────────────────────────────

alter table public.venues
  add column if not exists search_vector tsvector;

create or replace function public.venue_search_vector(
  p_name text,
  p_primary_category text,
  p_categories text[],
  p_sub_categories text[],
  p_neighborhood text,
  p_city text,
  p_description text
) returns tsvector
language sql
immutable
as $$
  select
    setweight(to_tsvector('english'::regconfig, coalesce(p_name, '')), 'A')
    || setweight(to_tsvector('english'::regconfig,
         coalesce(p_primary_category, '') || ' '
         || coalesce(array_to_string(p_categories, ' '), '') || ' '
         || coalesce(array_to_string(p_sub_categories, ' '), '')), 'B')
    || setweight(to_tsvector('english'::regconfig, coalesce(p_neighborhood, '') || ' ' || coalesce(p_city, '')), 'C')
    || setweight(to_tsvector('english'::regconfig, coalesce(p_description, '')), 'D')
$$;

create or replace function public.venues_set_search_vector()
returns trigger
language plpgsql
as $$
begin
  new.search_vector := public.venue_search_vector(
    new.name, new.primary_category, new.categories, new.sub_categories,
    new.neighborhood, new.city, new.description
  );
  return new;
end;
$$;

drop trigger if exists venues_search_vector on public.venues;
create trigger venues_search_vector
  before insert or update of name, primary_category, categories, sub_categories, neighborhood, city, description
  on public.venues
  for each row
  execute function public.venues_set_search_vector();

update public.venues
set search_vector = public.venue_search_vector(
  name, primary_category, categories, sub_categories, neighborhood, city, description
);

create index if not exists idx_venues_search_vector
  on public.venues using gin (search_vector);

-- ── Shared: p_units jsonb → one row per unit ───────────────────────────────
-- Each unit's tsquery is "<its own words> or "<term 1>" or "<term 2>" …" in
-- websearch syntax: AND binds tighter than OR there, and a quoted term is a
-- phrase, so "old clothes" + ["thrift", "second hand"] becomes
-- (old & cloth) | thrift | (second <-> hand). websearch_to_tsquery never
-- raises on odd input. Units that can match nothing (stop words only, no
-- synonyms) are dropped rather than failing every row.

create or replace function public.search_units(p_units jsonb)
returns table (txt text, q tsquery, cats text[], subs text[])
language sql
immutable
as $$
  select txt, q, cats, subs
  from (
    select
      coalesce(u->>'text', '') as txt,
      websearch_to_tsquery('english'::regconfig, concat_ws(' or ',
        nullif(u->>'text', ''),
        (select string_agg('"' || replace(t, '"', '') || '"', ' or ')
           from jsonb_array_elements_text(coalesce(u->'terms', '[]'::jsonb)) as t)
      )) as q,
      array(select jsonb_array_elements_text(coalesce(u->'categories', '[]'::jsonb))) as cats,
      array(select jsonb_array_elements_text(coalesce(u->'subCategories', '[]'::jsonb))) as subs
    from jsonb_array_elements(
      case when jsonb_typeof(p_units) = 'array' then p_units else '[]'::jsonb end
    ) as u
  ) x
  where numnode(q) > 0 or cardinality(cats) > 0 or cardinality(subs) > 0 or length(txt) >= 5
$$;

-- ── search_venues ──────────────────────────────────────────────────────────

create or replace function public.search_venues(
  p_query text,
  p_units jsonb,
  p_market text default null,
  p_limit int default 24
) returns setof public.venues
language sql
stable
security invoker
set search_path = public, extensions
as $$
  with units as (select * from public.search_units(p_units))
  select v.*
  from public.venues v
  cross join lateral (
    select
      bool_and(
        coalesce(v.search_vector @@ u.q, false)
        or v.categories && u.cats
        or v.sub_categories && u.subs
        or (length(u.txt) >= 5 and word_similarity(u.txt, v.name) >= 0.4)
      ) as matched,
      bool_and(coalesce(v.search_vector @@ u.q, false)) as text_hit,
      sum(ts_rank(coalesce(v.search_vector, ''::tsvector), u.q)) as rank
    from units u
  ) m
  where v.is_permanent
    and not v.is_host_only
    and (p_market is null or v.market = p_market)
    and coalesce(m.matched, true)
  order by
    case
      when to_tsvector('english'::regconfig, v.name) @@ websearch_to_tsquery('english'::regconfig, coalesce(p_query, '')) then 0
      when coalesce(m.text_hit, false) then 1
      else 2
    end,
    coalesce(m.rank, 0) desc,
    v.is_featured desc,
    v.id
  limit greatest(coalesce(p_limit, 24), 1)
$$;

-- ── search_events ──────────────────────────────────────────────────────────
-- The event document is search_vector (title, description, venue name,
-- tags, raw source category) plus the classified categories/sub-categories,
-- which search_text never included. Built per row at query time: upcoming
-- events are a couple of thousand rows.

create or replace function public.search_events(
  p_query text,
  p_units jsonb,
  p_market text default null,
  p_limit int default 24
) returns setof public.events
language sql
stable
security invoker
set search_path = public, extensions
as $$
  with units as (select * from public.search_units(p_units))
  select e.*
  from public.events e
  join public.venues v on v.id = e.venue_id
  cross join lateral (
    select coalesce(e.search_vector, ''::tsvector)
      || to_tsvector('english'::regconfig,
           coalesce(array_to_string(e.categories, ' '), '') || ' '
           || coalesce(array_to_string(e.sub_categories, ' '), '')) as doc
  ) d
  cross join lateral (
    select
      bool_and(
        d.doc @@ u.q
        or e.categories && u.cats
        or e.sub_categories && u.subs
      ) as matched,
      bool_and(d.doc @@ u.q) as text_hit
    from units u
  ) m
  where e.start_time >= now()
    and (p_market is null or v.market = p_market)
    and coalesce(m.matched, true)
  order by
    case
      when to_tsvector('english'::regconfig, e.title) @@ websearch_to_tsquery('english'::regconfig, coalesce(p_query, '')) then 0
      when coalesce(m.text_hit, false) then 1
      else 2
    end,
    e.is_featured desc,
    e.sort_demoted asc,
    e.start_time asc
  limit greatest(coalesce(p_limit, 24), 1)
$$;

grant execute on function public.search_venues(text, jsonb, text, int) to anon, authenticated;
grant execute on function public.search_events(text, jsonb, text, int) to anon, authenticated;
grant execute on function public.search_units(jsonb) to anon, authenticated;
