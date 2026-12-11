-- Typo search was timing out for the website (anon role, 3s limit).
-- Follow-up to 20261223000000_event_time_windows.sql, which brought in the
-- typo fallback from 20261216.
--
-- In search_venues / search_events the `units` CTE (the search words plus
-- each one's "is this a typo?" check, a NOT EXISTS over the whole table)
-- is referenced once, so Postgres inlines it, and re-runs that NOT EXISTS
-- for every row being searched. Under RLS the full-text match can't use
-- the GIN index, so a typo search ("musuem") scanned venues ~2,700 times:
-- 2–3+ s for anon vs ~0.6 s for service_role (no RLS). Measured 2026-12-11.
--
-- `as materialized` computes the units once per search. Bodies are
-- otherwise identical, signatures unchanged (create or replace), results
-- unchanged. Safe to run any time, and to re-run.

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
  with units as materialized (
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

create or replace function public.search_events(
  p_query text,
  p_units jsonb,
  p_market text default null,
  p_limit int default 24,
  p_starts_after timestamptz default null,
  p_ends_before timestamptz default null
) returns setof public.events
language sql
stable
security invoker
set search_path = public, extensions
as $$
  with units as materialized (
    select
      u.*,
      (
        not u.has_synonyms
        and position(' ' in u.txt) = 0
        and length(u.txt) >= 5
        and not exists (
          select 1 from public.events x
          where x.search_vector @@ u.q
            and coalesce(
                  x.end_time,
                  case when x.event_kind = 'exhibition' then 'infinity'::timestamptz
                       else x.start_time + interval '3 hours' end
                ) >= coalesce(p_starts_after, now())
            and (p_ends_before is null or x.start_time < p_ends_before)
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
  where coalesce(
          e.end_time,
          case when e.event_kind = 'exhibition' then 'infinity'::timestamptz
               else e.start_time + interval '3 hours' end
        ) >= coalesce(p_starts_after, now())
    and (p_ends_before is null or e.start_time < p_ends_before)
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
