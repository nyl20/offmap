import 'dotenv/config';
import { getDb } from '../db/supabase.js';
import { toUtcIso } from '../scrapers/utils.js';
import { DEFAULT_MARKET_SLUG, getMarket } from '../config/markets.js';

// One-time repair for events stored before normalizeEventTimes()
// (scrapers/utils.js) existed. Sources that sent naive local timestamps had
// them stored as if they were UTC — e.g. RA's 9pm Detroit club night saved
// as 21:00Z (4pm ET). insert_event's ON CONFLICT (source_url) DO NOTHING
// means a re-scrape never corrects an existing row, so they're fixed here:
// the stored UTC wall-clock *is* the original local wall-clock, so it's
// reinterpreted in the event's own time zone.
//
// Only sources verified to have sent naive timestamps belong in SOURCES —
// running this on a source that sent real UTC would shift it wrongly.
// Dry run unless --commit.
const SOURCES = ['Resident Advisor', 'TimeOut NYC'];
const commit = process.argv.includes('--commit');
const db = getDb();

const naive = iso => iso ? new Date(iso).toISOString().replace(/Z$/, '') : null;

const rows = [];
for (let from = 0; ; from += 1000) {
  const { data, error } = await db.from('events')
    .select('id, title, source_name, start_time, end_time, timezone')
    .in('source_name', SOURCES).order('id').range(from, from + 999);
  if (error) throw new Error(error.message);
  rows.push(...data);
  if (data.length < 1000) break;
}

const updates = rows.map(e => {
  const tz = e.timezone ?? getMarket(DEFAULT_MARKET_SLUG).timezone;
  return {
    id: e.id, title: e.title, source_name: e.source_name, tz,
    from: e.start_time,
    start_time: toUtcIso(naive(e.start_time), tz),
    end_time: e.end_time ? toUtcIso(naive(e.end_time), tz) : null,
  };
});

console.log(`${updates.length} events (${SOURCES.join(', ')})`);
for (const u of updates.slice(0, 10)) {
  const local = new Intl.DateTimeFormat('en-US', { timeZone: u.tz, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(u.start_time));
  console.log(`  [${u.id}] ${u.title.slice(0, 50)}: ${u.from} → ${u.start_time}  (= ${local} ${u.tz})`);
}

if (!commit) {
  console.log('Dry run — nothing written. Re-run with --commit to apply. Not idempotent: run --commit once.');
  process.exit(0);
}
let ok = 0;
for (const u of updates) {
  const { error } = await db.from('events').update({ start_time: u.start_time, end_time: u.end_time })
    .eq('id', u.id).eq('start_time', u.from); // guard: skip a row that changed since it was read
  if (error) console.error(`  [${u.id}] ${error.message}`); else ok++;
}
console.log(`Updated ${ok}/${updates.length}.`);
