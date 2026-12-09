import 'dotenv/config';
import { getDb } from '../db/supabase.js';

// Manual override for the "event host only" flag (migration
// 20261212000000_add_venue_host_only.sql), and it stays fixed: sets
// is_host_only AND host_only_locked, so the name rule in
// recompute_venue_host_only() never touches these rows again.
//
//   --host-only false  keep a real destination listed as a place even though
//                      its name matches the rule (e.g. a flagship library)
//   --host-only true   hide a venue from place lists while its events keep
//                      showing (e.g. a church that only hosts classes)
//   --unlock           hand the rows back to the name rule
//
//   npm run set-venue-host-only -- --ids 36182,56465 --host-only false
//   npm run set-venue-host-only -- --ids 1234 --unlock
const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };

const ids = (flag('--ids') ?? '').split(',').map(Number).filter(Boolean);
const unlock = args.includes('--unlock');
const value = flag('--host-only');
if (!ids.length || (!unlock && !['true', 'false'].includes(value))) {
  console.error('Usage: --ids 1,2 --host-only true|false   |   --ids 1,2 --unlock');
  process.exit(1);
}

const db = getDb();
const { error: colErr } = await db.from('venues').select('host_only_locked').limit(1);
if (colErr) throw new Error('Apply supabase/migrations/20261212000000_add_venue_host_only.sql first.');

const patch = unlock ? { host_only_locked: false } : { is_host_only: value === 'true', host_only_locked: true };
const { error } = await db.from('venues').update(patch).in('id', ids);
if (error) throw new Error(`update failed: ${error.message}`);

if (unlock) {
  const { error: rpcErr } = await db.rpc('recompute_venue_host_only', { p_dry_run: false });
  if (rpcErr) throw new Error(`recompute_venue_host_only failed: ${rpcErr.message}`);
}
const { data } = await db.from('venues')
  .select('id, name, is_host_only, host_only_locked, is_permanent, can_display').in('id', ids);
console.table(data);
const missing = ids.filter(id => !data.some(v => v.id === id));
if (missing.length) console.warn(`No venue with id: ${missing.join(', ')}`);
