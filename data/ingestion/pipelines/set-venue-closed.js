import 'dotenv/config';
import { getDb } from '../db/supabase.js';

// Marks venues permanently closed (migration 20261218000000_add_venue_closure.sql)
// or resolves their closure flags. A closed venue is hidden along with its
// events, and stays hidden through re-scrapes: upsert_venue never touches the
// closure columns, so the next OSM/Eventbrite/etc. upsert matches the same
// row instead of recreating it (which is why we close rather than delete).
//
//   --close   [--note "text"] [--source manual]   hide; open flags -> confirmed
//   --open                                         still open; open flags resolved:
//                                                  domain_hijacked/parked -> confirmed
//                                                  (the domain stays blocked),
//                                                  everything else -> dismissed
//   --reopen                                       undo --close
//
//   npm run set-venue-closed -- --ids 51189 --close --note "closed 2025, per owner"
//   npm run set-venue-closed -- --ids 4154 --open
const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const ids = (opt('--ids') ?? '').split(',').map(Number).filter(Boolean);
const mode = ['--close', '--open', '--reopen'].filter(m => args.includes(m));
if (!ids.length || mode.length !== 1) {
  console.error('Usage: --ids 1,2 (--close [--note "..."] | --open | --reopen)');
  process.exit(1);
}

const db = getDb();
const { error: colErr } = await db.from('venues').select('permanently_closed_at').limit(1);
if (colErr) throw new Error('Apply supabase/migrations/20261218000000_add_venue_closure.sql first.');

const now = new Date().toISOString();
async function resolveFlags(filter, status) {
  let q = db.from('venue_closure_flags').update({ status, resolved_at: now }).in('venue_id', ids).eq('status', 'open');
  q = filter(q);
  const { error } = await q;
  if (error) throw new Error(`resolving flags failed: ${error.message}`);
}

if (mode[0] === '--close') {
  const { error } = await db.from('venues').update({
    permanently_closed_at: now,
    closure_source: opt('--source') ?? 'manual',
    closure_note: opt('--note'),
  }).in('id', ids);
  if (error) throw new Error(`update failed: ${error.message}`);
  await resolveFlags(q => q, 'confirmed');
} else if (mode[0] === '--open') {
  await resolveFlags(q => q.in('signal', ['domain_hijacked', 'domain_parked']), 'confirmed');
  await resolveFlags(q => q.not('signal', 'in', '(domain_hijacked,domain_parked)'), 'dismissed');
  // Counts as a fresh check, so the 90-day recheck clock restarts.
  await db.from('venues').update({ closure_checked_at: now }).in('id', ids);
} else {
  const { error } = await db.from('venues')
    .update({ permanently_closed_at: null, closure_source: null, closure_note: null }).in('id', ids);
  if (error) throw new Error(`update failed: ${error.message}`);
}

// Venue display gate, then events (they inherit the venue's can_display).
for (const fn of ['recompute_venue_can_display', 'recompute_can_display']) {
  const { error } = await db.rpc(fn);
  if (error) throw new Error(`${fn} failed: ${error.message}`);
}

const { data } = await db.from('venues')
  .select('id, name, permanently_closed_at, closure_note, can_display').in('id', ids);
console.table(data.map(v => ({ ...v, closure_note: v.closure_note?.slice(0, 60) })));
const missing = ids.filter(id => !data.some(v => v.id === id));
if (missing.length) console.warn(`No venue with id: ${missing.join(', ')}`);
