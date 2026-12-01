-- Same signature as 20260830000000. merge_cross_name_duplicate_venues()'s
-- domain-equality branch had no distance check at all — any two venues
-- sharing a website domain merged into one row regardless of how far apart
-- they were. This silently collapsed multi-branch institutions that
-- legitimately share one domain (e.g. a museum's main building and a
-- separate branch location, both linking to the same organization's
-- website) into a single row sitting at whichever branch happened to win
-- the completeness_score/id tiebreak — losing the other branch's identity
-- and location entirely. Caught via the Metropolitan Museum of Art (main
-- building, 5th Ave) disappearing into "The Met Cloisters" (a branch 8km
-- away in Fort Tryon Park, also linking to metmuseum.org) on the scrape run
-- that first picked up the main building as its own OSM relation.
--
-- Fix: require the pair to also be within 2km of each other. This keeps the
-- common, safe case (same domain, same building — e.g. a venue scraped
-- twice under slightly different names) auto-merging, while no longer
-- treating "shares a domain" alone as proof of "is the same physical venue."
-- A legitimate cross-name duplicate more than 2km from its match is rare
-- enough, and the cost of a bad auto-merge high enough, that it's better
-- left to queue_low_confidence_venue_duplicates() for human review instead.
create or replace function merge_cross_name_duplicate_venues()
returns jsonb
language plpgsql
as $$
declare
  v_merged_count integer := 0;
  r record;
begin
  create temporary table cross_name_pairs on commit drop as
    select
      case when v1.completeness_score >= v2.completeness_score then v1.id else v2.id end as winner_id,
      case when v1.completeness_score >= v2.completeness_score then v2.id else v1.id end as loser_id
    from venues v1
    join venues v2
      on v2.id > v1.id
      and venue_website_domain(v1.website_url) = venue_website_domain(v2.website_url)
      and venue_website_domain(v1.website_url) <> ''
      and st_dwithin(v1.location, v2.location, 2000)
    where v1.location is not null and v2.location is not null
      and not v1.is_source_suspect and not v2.is_source_suspect;

  for r in select distinct winner_id, loser_id from cross_name_pairs
  loop
    if exists (select 1 from venues where id = r.winner_id)
       and exists (select 1 from venues where id = r.loser_id) then
      perform merge_venue_into(r.winner_id, r.loser_id);
      v_merged_count := v_merged_count + 1;
    end if;
  end loop;

  return jsonb_build_object('merged_count', v_merged_count);
end;
$$;
