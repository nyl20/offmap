import 'dotenv/config';
import fs from 'node:fs';
import { getDb } from '../db/supabase.js';
import {
  proposeVenueCategories, writeReport, applyVenueCategories, markReviewed,
  revertRun, recomputeVenueDisplay, hasProvenanceColumns, AUTO_APPLY_CONFIDENCE,
} from '../db/reclassify-venues.js';

// LLM venue recategorization. See db/reclassify-venues.js.
//
//   npm run reclassify-venues                         dry run over all displayable, unlocked venues
//   npm run reclassify-venues -- --limit 60           dry run, first 60
//   npm run reclassify-venues -- --ids 4030,6235      dry run, specific venues
//   npm run reclassify-venues -- --apply              apply the "auto" bucket (+ mark agreed ones reviewed)
//   npm run reclassify-venues -- --apply-file d.json  apply human-approved decisions from the review page
//   npm run reclassify-venues -- --revert <run_id>    undo a run
const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const db = getDb();
const runId = `reclassify-${new Date().toISOString().replace(/[:.]/g, '-')}`;

if (flag('--revert')) {
  const res = await revertRun(db, flag('--revert'));
  await recomputeVenueDisplay(db);
  console.log(`Reverted ${res.reverted}/${res.total} venues from ${flag('--revert')}.`);
  process.exit(0);
}

if (flag('--apply-file')) {
  if (!(await hasProvenanceColumns(db))) throw new Error('Apply supabase/migrations/20261202020000_add_venue_category_provenance.sql first.');
  const decisions = JSON.parse(fs.readFileSync(flag('--apply-file'), 'utf8'));
  let ok = 0;
  for (const d of decisions) {
    try {
      await applyVenueCategories(db, {
        id: d.id, categories: d.categories, sub_categories: d.sub_categories ?? [],
        primary_category: d.primary_category ?? d.categories[0] ?? null,
        source: 'manual', runId, reason: d.note ?? 'approved on review page',
      });
      ok++;
    } catch (err) { console.error(`  ${err.message}`); }
  }
  await recomputeVenueDisplay(db);
  console.log(`Applied ${ok}/${decisions.length} reviewed decisions. run_id=${runId}`);
  process.exit(0);
}

const apply = args.includes('--apply');
const ids = flag('--ids')?.split(',').map(Number).filter(Boolean);
const limit = flag('--limit') ? Number(flag('--limit')) : null;

const { provenance, results } = await proposeVenueCategories(db, {
  ids, limit,
  onProgress: (n, total) => { if (n % 50 === 0 || n === total) console.log(`  ${n}/${total}`); },
});
if (!provenance) console.warn('⚠ provenance migration not applied: locked venues are NOT being skipped, and --apply is disabled.');

const byBucket = b => results.filter(r => r.bucket === b);
const show = r => `  [${r.id}] ${r.name}: [${r.current.categories.join(', ')}] → [${r.proposed?.categories.join(', ') ?? '—'}]`
  + ` (${r.confidence ?? '?'}${r.quote_verified ? '' : ', quote unverified'}${r.strong_evidence ? '' : ', weak evidence'}) “${r.evidence_quote ?? ''}”`;

for (const b of ['auto', 'review', 'unchanged', 'error']) {
  const rows = byBucket(b);
  console.log(`\n${b.toUpperCase()} (${rows.length})`);
  rows.slice(0, b === 'unchanged' ? 5 : 40).forEach(r => console.log(show(r)));
}

const reportPath = writeReport(runId, { runId, generatedAt: new Date().toISOString(), autoApplyConfidence: AUTO_APPLY_CONFIDENCE, results });
console.log(`\nReport: ${reportPath}`);

if (!apply) {
  console.log('Dry run — nothing written. Re-run with --apply to apply the AUTO bucket.');
  process.exit(0);
}
if (!provenance) throw new Error('Apply supabase/migrations/20261202020000_add_venue_category_provenance.sql first.');

let applied = 0, reviewed = 0;
for (const r of byBucket('auto')) {
  try {
    await applyVenueCategories(db, {
      id: r.id, ...r.proposed, source: 'llm', runId,
      confidence: r.confidence, evidence_quote: r.evidence_quote, reason: r.reason,
    });
    applied++;
  } catch (err) { console.error(`  ${err.message}`); }
}
for (const r of byBucket('unchanged')) {
  const confident = r.confidence >= AUTO_APPLY_CONFIDENCE && r.quote_verified && r.strong_evidence;
  await markReviewed(db, { id: r.id, primary_category: r.proposed.primary_category, lock: confident }).catch(err => console.error(`  ${err.message}`));
  reviewed++;
}
await recomputeVenueDisplay(db);
console.log(`Applied ${applied} changes, marked ${reviewed} unchanged venues reviewed. run_id=${runId}  (undo: --revert ${runId})`);
