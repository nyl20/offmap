import 'dotenv/config';
import { getDb } from '../db/supabase.js';
import { checkVenueClosures, listOpenClosureFlags, RECHECK_DAYS } from '../db/venue-closure.js';

// Checks displayed places with no live events whose website hasn't been
// looked at in 90 days, queues review flags in venue_closure_flags, then
// prints every open flag. Website signals never close a venue by themselves;
// review each one and run set-venue-closed. (The runner does a capped pass of
// this every run, so normally you only need --report.)
//
//   npm run audit-venue-closures                 check everything due, then report
//   npm run audit-venue-closures -- --report     just list open flags
//   npm run audit-venue-closures -- --limit 100
//   npm run audit-venue-closures -- --ids 51189,4017   check these now, any state
//   npm run audit-venue-closures -- --dry-run    check and print, write nothing
const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const ids = (opt('--ids') ?? '').split(',').map(Number).filter(Boolean);
const limit = Number(opt('--limit')) || null;
const dryRun = args.includes('--dry-run');

const db = getDb();

if (!args.includes('--report')) {
  console.log(`[closures] checking ${ids.length ? `venues ${ids.join(', ')}` : `venues not checked in ${RECHECK_DAYS} days`}${dryRun ? ' (dry run)' : ''}…`);
  const { checked, flagged, newFlags } = await checkVenueClosures(db, { ids: ids.length ? ids : null, limit, dryRun });
  console.log(`[closures] checked ${checked}; ${flagged.length} with signals; ${newFlags} new flag(s)${dryRun ? ' (not written)' : ''}`);
  if (dryRun) {
    for (const { venue, signals } of flagged) {
      for (const s of signals) console.log(`  [${venue.id}] ${venue.name} — ${s.signal}: ${s.detail}`);
    }
    process.exit(0);
  }
}

const open = await listOpenClosureFlags(db);
const order = ['closed_text', 'domain_hijacked', 'domain_parked', 'website_dead', 'website_mismatch'];
const help = {
  closed_text: 'site says the place closed — usually right; close it',
  domain_hijacked: 'domain lapsed, now spam (link already removed) — check whether the place still exists',
  domain_parked: 'domain lapsed, for sale (link already removed) — check whether the place still exists',
  website_dead: 'site gone — could be closed, renamed or moved; look it up',
  website_mismatch: 'site belongs to someone else now — wrong link or closed',
};
console.log(`\n=== ${open.length} open closure flag(s) ===`);
for (const signal of order) {
  const rows = open.filter(f => f.signal === signal);
  if (!rows.length) continue;
  console.log(`\n--- ${signal} (${rows.length}): ${help[signal]}`);
  for (const f of rows) {
    const v = f.venues ?? {};
    console.log(`  [${f.venue_id}] ${v.name} (${v.city ?? '?'})${v.can_display ? '' : ' [hidden]'} — ${f.detail}  <${f.url}>`);
  }
}
if (open.length) {
  console.log('\nResolve with:');
  console.log('  npm run set-venue-closed -- --ids 1,2 --close --note "why"   closed: hide it, confirm its flags');
  console.log('  npm run set-venue-closed -- --ids 1,2 --open                 still open: clear its flags');
}
