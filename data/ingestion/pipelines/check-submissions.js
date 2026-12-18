import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDb } from '../db/supabase.js';
import { runSubmissionChecks, followUpApprovedSubmissions } from '../db/submission-checks.js';

// Runs the automatic checks + enrichment on community submissions (the
// /suggest form) and stores the result on the row for /admin/submissions.
// The runner does the same every run; use this for instant results.
//
//   npm run check-submissions                    # pending rows not checked yet
//   npm run check-submissions -- --ids 1,2       # exactly these (any status)
//   npm run check-submissions -- --recheck       # every pending row again
//   npm run check-submissions -- --ids 1 --dry-run   # print + report, write nothing
//   npm run check-submissions -- --follow-up     # post-approval: event-source candidates
const args = process.argv.slice(2);
const opt = name => {
  const eq = args.find(a => a.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const ids = (opt('--ids') ?? '').split(',').map(Number).filter(Boolean);
const dryRun = args.includes('--dry-run');
const db = getDb();

if (args.includes('--follow-up')) {
  console.log(await followUpApprovedSubmissions(db, { log: m => console.log(m) }));
  process.exit(0);
}

const summary = await runSubmissionChecks(db, {
  ids: ids.length ? ids : null,
  recheck: args.includes('--recheck'),
  dryRun,
  log: m => console.log(m),
});

const ICON = { pass: '✓', warn: '!', fail: '✗' };
for (const r of summary.results) {
  if (r.error) continue;
  const { verdict, checks, proposed, duplicates } = r.review;
  console.log(`\n#${r.id} ${r.name} → ${verdict}`);
  for (const c of checks) console.log(`  ${ICON[c.status]} ${c.label}: ${c.detail}`);
  if (duplicates.length) console.log('  duplicates:', duplicates);
  console.log('  proposed:', JSON.stringify({ ...proposed, sources: undefined }, null, 2).replace(/\n/g, '\n  '));
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const reportPath = path.join(ROOT, 'logs', `check-submissions-${stamp}.json`);
fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, JSON.stringify(summary, null, 2));
console.log(`\nChecked ${summary.checked}, failed ${summary.failed}${dryRun ? ' (dry run — nothing written)' : ''}. Report: ${path.relative(process.cwd(), reportPath)}`);
process.exit(0);
