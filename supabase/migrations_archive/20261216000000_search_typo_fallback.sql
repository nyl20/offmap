-- Search typo fallback, tightened (2026-12-06). Follow-up to
-- 20261215000000_search_vectors_and_rpcs.sql.
--
-- The first version tried a trigram near-miss (word_similarity >= 0.4) on
-- every unit of 5+ letters, as an extra way to match. Live results showed
-- that's too loose:
--   * "the met" pulled in "Museum of the Moving Image" — the shared word
--     "the" alone scores ~0.5.
--   * "libraries" pulled in "Cafe con Libros" even though real Library
--     matches existed.
-- Now the near-miss is a true "did you mean": it applies only to a unit that
--   (a) is a single plain word (no synonyms / categories — intents are
--       recognized words, not typos), and
--   (b) has NO exact full-text match among the rows being searched.
-- So "musuem" (no exact hits) still finds museums, and nothing else changes.
-- search_events gains the same fallback against event title and venue name.
--
-- Also: units whose text is only stop words ("about", "which") and carry no
-- synonyms are dropped instead of kept for the near-miss check.
--
-- Safe to apply any time — signatures of search_venues / search_events are
-- unchanged, so the deployed web app keeps working.

drop function if exists public.search_units(jsonb);

create function public.search_units(p_units jsonb)
returns table (txt text, q tsquery, cats text[], subs text[], has_synonyms boolean)
language sql
immutable
as $$
  select txt, q, cats, subs, has_synonyms
  from (
    select
      coalesce(u->>'text', '') as txt,
      websearch_to_tsquery('english'::regconfig, concat_ws(' or ',
        nullif(u->>'text', ''),
        (select string_agg('"' || replace(t, '"', '') || '"', ' or ')
           from jsonb_array_elements_text(coalesce(u->'terms', '[]'::jsonb)) as t)
      )) as q,
      array(select jsonb_array_elements_text(coalesce(u->'categories', '[]'::jsonb))) as cats,
      array(select jsonb_array_elements_text(coalesce(u->'subCategories', '[]'::jsonb))) as subs,
      (jsonb_array_length(coalesce(u->'terms', '[]'::jsonb))
        + jsonb_array_length(coalesce(u->'categories', '[]'::jsonb))
        + jsonb_array_length(coalesce(u->'subCategories', '[]'::jsonb))) > 0 as has_synonyms
    from jsonb_array_elements(
      case when jsonb_typeof(p_units) = 'array' then p_units else '[]'::jsonb end
    ) as u
  ) x
  where numnode(q) > 0 or cardinality(cats) > 0 or cardinality(subs) > 0
$$;

grant execute on function public.search_units(jsonb) to anon, authenticated;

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
  with units as (
    select
      u.*,
      (
        not u.has_synonyms
        and position(' ' in u.txt) = 0
        and length(u.txt) >= 5
        and not exists (
          select 1 from public.venues x
          where x.search_vector @@ u.q
            and x.is_permanent and not x.is_host_only
            and (p_market is null or x.market = p_market)
        )
      ) as fuzzy
    from public.search_units(p_units) u
  )
  select v.*
  from public.venues v
  cross join lateral (
    select
      bool_and(
        coalesce(v.search_vector @@ u.q, false)
        or v.categories && u.cats
        or v.sub_categories && u.subs
        or (u.fuzzy and word_similarity(u.txt, v.name) >= 0.4)
      ) as matched,
      bool_and(coalesce(v.search_vector @@ u.q, false)) as text_hit,
      sum(
        ts_rank(coalesce(v.search_vector, ''::tsvector), u.q)
        + case when u.fuzzy then word_similarity(u.txt, v.name) else 0 end
      ) as rank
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
  with units as (
    select
      u.*,
      (
        not u.has_synonyms
        and position(' ' in u.txt) = 0
        and length(u.txt) >= 5
        and not exists (
          select 1 from public.events x
          where x.search_vector @@ u.q
            and x.start_time >= now()
        )
      ) as fuzzy
    from public.search_units(p_units) u
  )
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
        or (u.fuzzy and (word_similarity(u.txt, e.title) >= 0.4 or word_similarity(u.txt, v.name) >= 0.4))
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
