// event_sources CRUD + health-tracking, parallel to db/funnel.js but for
// the generic-URL source registry rather than venues/events. Kept as its
// own module (not folded into funnel.js) since it's read/written
// exclusively by scrapers/genericurl/ and pipelines/onboard-source.js — not
// part of the shared upsertVenue/insertEvent path every other scraper goes
// through.
//
// Plain `.from('event_sources')` calls rather than RPCs for everything but
// the bulk health recompute: unlike upsert_venue/insert_event, nothing here
// needs PostGIS construction or a COALESCE-based progressive merge — a
// straightforward row update is enough, matching how runner.js already
// does plain `.from('venues').update(...)` for its own simple writes.

// Must stay in sync with the reason codes genericurl/pipeline.js can
// produce with a non-null reasonCode that ISN'T a real failure — a pipeline
// limitation (LLM budget hit) or a quality signal (low confidence), not the
// source itself being unreachable/broken.
const SOFT_REASON_CODES = new Set(['llm_budget_exhausted', 'render_unsupported', 'llm_error']);

// processSource() statuses after which the page's content hash may be stored
// (see recordSourceCheck). 'unchanged' already matches the stored hash.
const HASH_SETTLING_STATUSES = new Set(['success', 'low_confidence', 'success_empty', 'unchanged']);

export async function getActiveSources(db) {
  const { data, error } = await db.from('event_sources').select('*').in('status', ['active', 'quiet']);
  if (error) throw new Error(`getActiveSources failed: ${error.message}`);
  return data ?? [];
}

export async function getSourceByUrl(db, url) {
  const { data, error } = await db.from('event_sources').select('*').eq('url', url).maybeSingle();
  if (error) throw new Error(`getSourceByUrl failed: ${error.message}`);
  return data;
}

async function getSourceById(db, id) {
  const { data, error } = await db.from('event_sources').select('*').eq('id', id).maybeSingle();
  if (error) throw new Error(`getSourceById failed: ${error.message}`);
  return data;
}

// Inserts as 'candidate' unless the caller explicitly passes
// `status: 'active'` — only pipelines/seed-sources.js does, for its
// hand-verified lists (config/art-sources.json, config/bookstore-sources.json). Everything discovered or
// onboarded ad hoc still waits for a human to promote it (see
// supabase/reviews/event_sources_review.sql).
//
// `market` defaults to 'nyc' — every call site predating the Metro Detroit
// expansion keeps onboarding NYC sources unchanged. It's stamped onto every
// event row the genericurl scraper later produces from this source (see
// scrapers/genericurl/index.js's toEventRow), which is what lets
// upsertVenue validate/write the right market for venues discovered through
// a generic-URL source.
//
// contentKind / renderMode / minRecheckHours map to the columns added in
// supabase/migrations/20261203000000_add_exhibitions.sql; they're only sent
// when set to a non-default value, so onboarding a plain events URL still
// works against a database without that migration.
export async function insertSource(db, {
  url, venueId = null, market = 'nyc', status = 'candidate',
  contentKind = null, renderMode = null, minRecheckHours = null,
  fallbackCategoryHints = null,
}) {
  const row = { url, venue_id: venueId, status: status === 'active' ? 'active' : 'candidate', market };
  if (contentKind && contentKind !== 'events') row.content_kind = contentKind;
  if (renderMode && renderMode !== 'http') row.render_mode = renderMode;
  if (minRecheckHours) row.min_recheck_hours = minRecheckHours;
  // Column from supabase/migrations/20261214000000_bookstore_sources.sql —
  // only sent when set, same as the columns above.
  if (fallbackCategoryHints?.length) row.fallback_category_hints = fallbackCategoryHints;
  const { data, error } = await db.from('event_sources')
    .insert(row)
    .select('*')
    .single();
  if (error) throw new Error(`insertSource failed: ${error.message}`);
  return data;
}

// Latest date a source's rows reach: start_time for one-off events, the
// closing date for exhibitions. recompute_source_health flips an 'active'
// source to 'quiet' when this falls 45 days behind — an exhibitions page
// whose shows all opened months ago is still very much live while they're
// on view.
function maxSeenTime(rows) {
  const times = (rows ?? [])
    .map(r => new Date(r.event_kind === 'exhibition' ? (r.end_time ?? r.start_time) : r.start_time))
    .filter(d => !isNaN(d));
  if (!times.length) return null;
  return new Date(Math.max(...times.map(d => d.getTime()))).toISOString();
}

// Records the outcome of one genericurl/pipeline.js processSource() call.
// Resets consecutive_failure_count to 0 on any check that wasn't a hard
// failure (even a zero-row 'success_empty'/'unchanged' result — the source
// was still successfully reached); increments it by 1 on a hard failure.
export async function recordSourceCheck(db, id, result) {
  const current = await getSourceById(db, id);
  const isHardFailure = result.reasonCode != null && !SOFT_REASON_CODES.has(result.reasonCode);

  const patch = { last_checked_at: result.checkedAt };

  if (isHardFailure) {
    patch.last_error = result.message ?? result.reasonCode;
    patch.last_error_reason_code = result.reasonCode;
    patch.consecutive_failure_count = (current?.consecutive_failure_count ?? 0) + 1;
  } else {
    patch.consecutive_failure_count = 0;
    patch.last_error = null;
    patch.last_error_reason_code = result.reasonCode ?? null;
  }

  // Only remember the page's hash once it was actually read to a result.
  // Saving it on an LLM-budget skip, a Gemini outage or an empty extraction
  // made the next run short-circuit as 'unchanged', so that page was never
  // extracted again until its text happened to change.
  // (A 'low_confidence' result can also carry llm_budget_exhausted — tier 1
  // rows kept while the LLM tiers were skipped — so check both.)
  if (result.contentHash && HASH_SETTLING_STATUSES.has(result.status)
      && result.reasonCode !== 'llm_budget_exhausted' && result.reasonCode !== 'llm_error') {
    patch.last_content_hash = result.contentHash;
  }
  if (result.detectionTier) patch.detection_tier = result.detectionTier;
  if (result.renderMode)    patch.render_mode = result.renderMode;
  if (result.platform)      patch.platform = result.platform;

  if (result.status === 'success' || result.status === 'low_confidence') {
    patch.last_success_at = result.checkedAt;
    const newSeenAt = maxSeenTime(result.rows);
    const prevSeenAt = current?.last_event_seen_at ? new Date(current.last_event_seen_at) : null;
    if (newSeenAt && (!prevSeenAt || new Date(newSeenAt) > prevSeenAt)) {
      patch.last_event_seen_at = newSeenAt;
    }
  }

  const { error } = await db.from('event_sources').update(patch).eq('id', id);
  if (error) throw new Error(`recordSourceCheck failed: ${error.message}`);
}

export async function recomputeSourceHealth(db) {
  const { data, error } = await db.rpc('recompute_source_health');
  if (error) throw new Error(`recompute_source_health failed: ${error.message}`);
  return data;
}
