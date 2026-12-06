import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fetchVenueWebsiteEvidence } from '../scrapers/local-spots/venueEvidence.js';
import { classifyVenueWithLLM, PROMPT_VERSION } from './llm-categorize.js';
import { CATEGORIES } from '../scrapers/classify.js';

const DATA_DIR   = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const CACHE_PATH = path.join(DATA_DIR, 'reclassify-cache.json');
const PAGE_SIZE  = 1000;
const CONCURRENCY = 6;

export const AUTO_APPLY_CONFIDENCE = 0.85;

const sameSet = (a, b) => {
  const A = new Set(a ?? []), B = new Set(b ?? []);
  return A.size === B.size && [...A].every(x => B.has(x));
};

// Mirrors primaryCategory() in packages/shared/src/categories.ts — what the
// app shows today for a venue with no primary_category set.
const canonicalPrimary = cats => CATEGORIES.find(c => (cats ?? []).includes(c)) ?? null;

/** Whether the provenance migration (20261202020000) has been applied. */
export async function hasProvenanceColumns(db) {
  const { error } = await db.from('venues').select('categories_locked').limit(1);
  return !error;
}

async function fetchCandidates(db, { ids, limit, provenance }) {
  const cols = 'id, name, description, website_url, categories, sub_categories, can_display'
    + (provenance ? ', primary_category, categories_locked, categories_source, categories_reviewed_at' : '');
  const rows = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    let q = db.from('venues').select(cols).order('id', { ascending: true }).range(from, from + PAGE_SIZE - 1);
    if (ids?.length) q = q.in('id', ids);
    else q = q.eq('can_display', true);
    const { data, error } = await q;
    if (error) throw new Error(`fetching venues failed: ${error.message}`);
    rows.push(...data);
    if (data.length < PAGE_SIZE) break;
  }
  const out = rows.filter(v => !v.categories_locked);
  return limit ? out.slice(0, limit) : out;
}

async function recentEventTitles(db, venueId) {
  const { data } = await db.from('events').select('title').eq('venue_id', venueId)
    .order('start_time', { ascending: false }).limit(10);
  return (data ?? []).map(e => e.title).filter(Boolean);
}

async function buildEvidence(db, venue) {
  const website = venue.website_url
    ? await fetchVenueWebsiteEvidence(venue.website_url, venue.name)
    : { status: 'none', text: null };
  const events = await recentEventTitles(db, venue.id);
  const parts = [
    venue.description && `Stored description: ${venue.description}`,
    website.text && `--- From the venue's own website (${venue.website_url}) ---\n${website.text}`,
    events.length && `Recent event titles at this venue (weak signal): ${events.join(' | ')}`,
    `Current categories (may be wrong): ${(venue.categories ?? []).join(', ') || 'none'}`,
  ].filter(Boolean);
  return {
    text: parts.join('\n\n'),
    websiteStatus: website.status,
    // Strong evidence = something that states what the place IS. Event titles
    // and the name alone are not enough to auto-apply a change.
    hasStrongEvidence: Boolean(website.text || venue.description),
  };
}

function loadCache() {
  try { return JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8')); } catch { return {}; }
}
function saveCache(cache) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CACHE_PATH, JSON.stringify(cache));
}

function bucketFor(venue, proposal, evidence) {
  if (proposal.error) return 'error';
  const current = venue.categories ?? [];
  const categoriesChanged = !sameSet(current, proposal.categories);
  if (!categoriesChanged) return 'unchanged';
  // Emptying a venue's categories hides it from the map — always a human call.
  if (!proposal.categories.length) return 'review';
  if (proposal.confidence >= AUTO_APPLY_CONFIDENCE && proposal.quote_verified && evidence.hasStrongEvidence) return 'auto';
  return 'review';
}

async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const idx = i++; out[idx] = await fn(items[idx], idx); }
  }));
  return out;
}

/**
 * Proposes categories for every displayable, unlocked venue (or `ids`).
 * No DB writes. Results are cached on disk by venue id + evidence hash +
 * PROMPT_VERSION, so re-runs only pay for venues whose evidence changed.
 */
export async function proposeVenueCategories(db, { ids, limit, onProgress } = {}) {
  const provenance = await hasProvenanceColumns(db);
  const venues = await fetchCandidates(db, { ids, limit, provenance });
  const cache = loadCache();
  let done = 0, sinceSave = 0;

  const results = await mapLimit(venues, CONCURRENCY, async venue => {
    const evidence = await buildEvidence(db, venue);
    const key = `${venue.id}:${crypto.createHash('sha1').update(PROMPT_VERSION + venue.name + evidence.text).digest('hex').slice(0, 16)}`;
    let proposal = cache[key];
    if (!proposal) {
      try {
        proposal = await classifyVenueWithLLM({ name: venue.name, evidenceText: evidence.text });
        cache[key] = proposal;
        if (++sinceSave >= 25) { saveCache(cache); sinceSave = 0; }
      } catch (err) {
        proposal = { error: err.message };
      }
    }
    onProgress?.(++done, venues.length);
    return {
      id: venue.id,
      name: venue.name,
      website_url: venue.website_url,
      website_status: evidence.websiteStatus,
      strong_evidence: evidence.hasStrongEvidence,
      current: { categories: venue.categories ?? [], sub_categories: venue.sub_categories ?? [], primary_category: venue.primary_category ?? canonicalPrimary(venue.categories) },
      proposed: proposal.error ? null : {
        categories: proposal.categories, sub_categories: proposal.sub_categories, primary_category: proposal.primary_category,
      },
      confidence: proposal.confidence ?? null,
      evidence_quote: proposal.evidence_quote ?? null,
      quote_verified: proposal.quote_verified ?? false,
      reason: proposal.reason ?? proposal.error ?? null,
      bucket: bucketFor(venue, proposal, evidence),
    };
  });
  saveCache(cache);
  return { provenance, results };
}

export function writeReport(runId, payload) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const file = path.join(DATA_DIR, `reclassify-report-${runId}.json`);
  fs.writeFileSync(file, JSON.stringify(payload, null, 2));
  return file;
}

/**
 * Writes one venue's new categories, locks it, and logs the change to
 * venue_category_changes so it can be reverted. Requires the provenance
 * migration.
 */
export async function applyVenueCategories(db, {
  id, categories, sub_categories = [], primary_category = null, name = null,
  source, runId, confidence = null, evidence_quote = null, reason = null,
}) {
  const bad = categories.filter(c => !CATEGORIES.includes(c));
  if (bad.length) throw new Error(`venue ${id}: unknown categories ${bad.join(', ')}`);
  if (primary_category && !categories.includes(primary_category)) throw new Error(`venue ${id}: primary ${primary_category} not in categories`);

  const { data: before, error: readErr } = await db.from('venues')
    .select('id, name, categories, sub_categories, primary_category, categories_locked, categories_source')
    .eq('id', id).single();
  if (readErr) throw new Error(`venue ${id}: ${readErr.message}`);

  const update = {
    categories, sub_categories,
    primary_category: primary_category ?? categories[0] ?? null,
    categories_source: source === 'revert' ? undefined : source,
    categories_locked: true,
    categories_reviewed_at: new Date().toISOString(),
  };
  if (name) {
    update.name = name;
    update.normalized_venue_name = name.toLowerCase().replace(/['’‘"“”]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  Object.keys(update).forEach(k => update[k] === undefined && delete update[k]);

  const { error } = await db.from('venues').update(update).eq('id', id);
  if (error) throw new Error(`venue ${id}: ${error.message}`);

  const { error: auditErr } = await db.from('venue_category_changes').insert({
    run_id: runId, venue_id: id, source,
    old_categories: before.categories ?? [], new_categories: categories,
    old_sub_categories: before.sub_categories ?? [], new_sub_categories: sub_categories,
    old_primary: before.primary_category, new_primary: update.primary_category,
    old_name: name ? before.name : null, new_name: name,
    old_locked: before.categories_locked, old_source: before.categories_source,
    confidence, evidence_quote, reason,
  });
  if (auditErr) throw new Error(`venue ${id}: audit insert failed: ${auditErr.message}`);
}

/** Marks a venue the LLM agreed with as reviewed (and pins its primary) without changing categories. */
export async function markReviewed(db, { id, primary_category, lock }) {
  const update = { categories_reviewed_at: new Date().toISOString() };
  if (lock) Object.assign(update, { primary_category, categories_source: 'llm', categories_locked: true });
  const { error } = await db.from('venues').update(update).eq('id', id);
  if (error) throw new Error(`venue ${id}: ${error.message}`);
}

/** Restores every venue changed in `runId` to its pre-run values. */
export async function revertRun(db, runId) {
  const { data, error } = await db.from('venue_category_changes').select('*').eq('run_id', runId).order('id', { ascending: false });
  if (error) throw new Error(error.message);
  const revertId = `revert-${runId}`;
  let reverted = 0;
  for (const c of data) {
    const update = {
      categories: c.old_categories, sub_categories: c.old_sub_categories, primary_category: c.old_primary,
      categories_locked: c.old_locked ?? false, categories_source: c.old_source ?? 'auto',
    };
    if (c.old_name) update.name = c.old_name;
    const { error: upErr } = await db.from('venues').update(update).eq('id', c.venue_id);
    if (upErr) { console.error(`  revert venue ${c.venue_id} failed: ${upErr.message}`); continue; }
    await db.from('venue_category_changes').insert({
      run_id: revertId, venue_id: c.venue_id, source: 'revert',
      old_categories: c.new_categories, new_categories: c.old_categories,
      old_sub_categories: c.new_sub_categories, new_sub_categories: c.old_sub_categories,
      old_primary: c.new_primary, new_primary: c.old_primary, reason: `revert of ${runId}`,
    });
    reverted++;
  }
  return { reverted, total: data.length };
}

export async function recomputeVenueDisplay(db) {
  const { error } = await db.rpc('recompute_venue_can_display');
  if (error) console.warn(`recompute_venue_can_display failed: ${error.message}`);
}
