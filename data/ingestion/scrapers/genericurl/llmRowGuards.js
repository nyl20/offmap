// Post-extraction checks on rows the events LLM tiers (extract/llmSmall.js,
// extract/llmLarge.js) returned, before they are scored. Each check rests on
// something the model itself reported about the page, never on a guess:
//
//   - weekday mismatch: the model read "Tuesday, Dec 1" but resolved it to a
//     date that isn't a Tuesday — almost always a wrong-year guess for a
//     year-less date (hand-edited venue pages rarely print the year). The
//     row is dropped rather than shifted: a date we can't confirm is worse
//     than a missing event.
//   - virtual-only events have no place on a map.
//   - closures / changed hours / private events aren't events anyone can go to.
//   - a clock time before 08:00 local is almost always a typo on the source
//     page (Literati listed an evening author talk as "7:00am"); the row is
//     kept but sent to review instead of auto-approval.

const WEEKDAY_PREFIXES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

// Titles that announce a schedule change or a store sale ("15% Off Books"),
// not an event. Anchored narrowly: a bare "closed" anywhere would also catch
// "Closed Captioned Screening".
export const NOISE_TITLE_RE = /^\s*closed\s*($|[-–—:!,.(])|\b(store|shop|bookstore) (is )?closed\b|\bclosed (for|on|early|today)\b|\b(store|shop|holiday|winter|summer|special) hours\b|\bprivate (event|party)\b|\b\d{1,2} ?% off\b/i;

const NAIVE_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/;

export function printedWeekdayIndex(text) {
  const m = /\b(sun|mon|tue|wed|thu|fri|sat)/i.exec(String(text ?? ''));
  return m ? WEEKDAY_PREFIXES.indexOf(m[1].toLowerCase()) : null;
}

// Local calendar date + hour of the model's start_time. The model returns
// naive local wall-clock values (ISO without offset); a value that does
// carry an offset/Z is converted into the market timezone first.
export function localDateParts(value, timeZone) {
  const s = String(value ?? '').trim();
  if (!s) return null;
  const hasZone = /([+-]\d{2}:?\d{2}|Z)$/i.test(s);
  if (!hasZone) {
    const m = NAIVE_DATE_RE.exec(s);
    if (!m) return null;
    const weekday = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay();
    return { weekday, hour: m[4] != null ? +m[4] : null };
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, weekday: 'short', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map(p => [p.type, p.value]));
  return { weekday: WEEKDAY_PREFIXES.indexOf(parts.weekday.slice(0, 3).toLowerCase()), hour: +parts.hour };
}

/**
 * @param rows      raw model rows (extract/llmSmall.js toRows shape) — start_time still naive local
 * @param timeZone  the source's market timezone
 * @returns { rows, dropped: { weekday_mismatch, virtual_only, closure_or_private } }
 *          rows have the model-only check fields removed; early-morning rows
 *          carry review_status 'needs_review'.
 */
export function guardLlmRows(rows, timeZone) {
  const dropped = { weekday_mismatch: 0, virtual_only: 0, closure_or_private: 0 };
  const kept = [];
  for (const r of rows ?? []) {
    const { weekday_text, is_virtual_only, is_closure_or_private, ...row } = r;

    if (is_virtual_only) { dropped.virtual_only++; continue; }
    if (is_closure_or_private || NOISE_TITLE_RE.test(row.title ?? '')) { dropped.closure_or_private++; continue; }

    const local = localDateParts(row.start_time, timeZone);
    const printed = printedWeekdayIndex(weekday_text);
    if (printed != null && local && local.weekday !== printed) { dropped.weekday_mismatch++; continue; }

    if (local?.hour != null && local.hour < 8 && !/T00:00(:00)?$/.test(String(row.start_time))) {
      row.review_status = 'needs_review';
    }
    kept.push(row);
  }
  return { rows: kept, dropped };
}
