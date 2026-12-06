import 'dotenv/config';
import { getDb } from '../db/supabase.js';
import { findCanceledEvents, deleteEvents } from '../db/canceled-events.js';

// One-time (and safe to re-run) cleanup of canceled listings already in the
// DB, plus the original listing each one replaces. New canceled listings are
// filtered at ingestion in pipelines/runner.js via isCanceledEvent().
// Report-only unless --commit is passed.
const commit = process.argv.includes('--commit');
const db = getDb();

const { canceled, twins } = await findCanceledEvents(db);
const fmt = e => `  [${e.id}] ${e.title} — ${e.source_name}, ${String(e.start_time).slice(0, 16)} ${e.can_display ? '[VISIBLE]' : '[hidden]'}`;

console.log(`\nCanceled listings (${canceled.length}):`);
canceled.forEach(e => console.log(fmt(e)));
console.log(`\nOriginal listings replaced by a canceled copy (${twins.length}):`);
twins.forEach(e => console.log(`${fmt(e)}  ← canceled by [${e.canceledBy}]`));

const ids = [...canceled, ...twins].map(e => e.id);
if (!commit) {
  console.log(`\nDry run — ${ids.length} events would be deleted. Re-run with --commit to delete.`);
} else {
  const { deleted, failed } = await deleteEvents(db, ids);
  console.log(`\nDeleted ${deleted} events.`);
  failed.forEach(f => console.log(`  failed [${f.id}]: ${f.error}`));
}
