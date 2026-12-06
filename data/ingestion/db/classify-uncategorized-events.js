import { classifyEventsWithLLM } from './llm-categorize.js';
import { normalizeTags } from '../scrapers/utils.js';

const BATCH = 25;
export const MIN_CONFIDENCE = 0.6;

/**
 * LLM fallback for upcoming events that scrapers/classify.js's keyword rules
 * left with no categories (mostly Eventbrite / Partiful / Luma, whose titles
 * are free-form: "S.A.D. Houseparty", "DYKEMAS: NAUGHTY OR NICE?").
 *
 * Writes ONLY the event row, deliberately never the venue: a one-off event
 * pushing its venue into a category is exactly how boutiques ended up as
 * museums (see 20261202020000_add_venue_category_provenance.sql).
 *
 * Dry run unless commit. Returns proposals for reporting.
 */
export async function classifyUncategorizedEvents(db, { commit = false, limit = null } = {}) {
  const nowIso = new Date().toISOString();
  const { data, error } = await db.from('events')
    .select('id, title, description, tags, source_name, venues(name)')
    .eq('categories', '{}')
    .or(`end_time.gte.${nowIso},and(end_time.is.null,start_time.gte.${nowIso})`)
    .order('start_time', { ascending: true })
    .limit(limit ?? 2000);
  if (error) throw new Error(`fetching uncategorized events failed: ${error.message}`);

  const proposals = [];
  for (let i = 0; i < data.length; i += BATCH) {
    const batch = data.slice(i, i + BATCH).map(e => ({
      id: e.id, title: e.title, description: e.description, venue_name: e.venues?.name, tags: normalizeTags(e.tags),
    }));
    let results;
    try {
      results = await classifyEventsWithLLM(batch);
    } catch (err) {
      console.error(`  [classify-uncategorized] batch ${i / BATCH + 1} failed: ${err.message.slice(0, 200)}`);
      continue;
    }
    for (const e of data.slice(i, i + BATCH)) {
      const r = results.get(e.id);
      if (!r) continue;
      proposals.push({ id: e.id, title: e.title, source_name: e.source_name, ...r, accepted: r.categories.length > 0 && r.confidence >= MIN_CONFIDENCE });
    }
  }

  let updated = 0;
  if (commit) {
    for (const p of proposals.filter(p => p.accepted)) {
      // .eq('categories','{}') guard: never overwrite an event that gained
      // categories some other way since it was read.
      const { error: upErr } = await db.from('events')
        .update({ categories: p.categories, sub_categories: p.sub_categories })
        .eq('id', p.id).eq('categories', '{}');
      if (upErr) console.error(`  [classify-uncategorized] event ${p.id}: ${upErr.message}`);
      else updated++;
    }
  }
  return { candidates: data.length, proposals, updated };
}
