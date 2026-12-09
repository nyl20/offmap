// Deterministic tier: "Add to calendar" links.
//
// Many event pages with no schema.org markup still print, for every event,
// a Google Calendar template link (calendar.google.com/calendar/render?
// action=TEMPLATE&text=…&dates=…&location=…&details=…) or an Outlook
// compose deeplink. Those links carry the event's exact title, start/end and
// location — the same data a person adds to their own calendar — so they are
// read here as structured records, with no LLM call. Seen live on Wix Events
// pages (cafeconlibrosbk.com, where the links sit JSON-escaped inside page
// scripts), and common on Squarespace and IndieCommerce event pages.
//
// Returns the same { rows, confidence, detectionTier } shape as
// extract/deterministic.js, or null when the page has no such links.

const GOOGLE_RE = /https?:\/\/(?:www\.)?calendar\.google\.com\/calendar\/(?:render|event|r\/eventedit)\?[^"'\s<>\\]+/gi;
const OUTLOOK_RE = /https?:\/\/outlook\.(?:live|office|office365)\.com\/(?:calendar|owa)\/[^"'\s<>\\]*deeplink\/compose\?[^"'\s<>\\]+/gi;

// Undo the escaping links get when they live inside JSON or HTML attributes.
function unescapePage(html) {
  return String(html ?? '')
    .replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u003d/gi, '=')
    .replace(/&amp;/g, '&')
    .replace(/&#0?38;/g, '&');
}

function cleanText(value, max = 1000) {
  if (!value) return null;
  const text = String(value)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
  return text ? text.slice(0, max) : null;
}

// Google `dates` halves: 20270118T200000Z (UTC), 20270118T200000 (floating
// local time), or 20270118 (all-day).
function googleStamp(stamp) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/i.exec(String(stamp ?? '').trim());
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  if (m[4] == null) return { value: date, allDay: true };
  const time = `${m[4]}:${m[5]}:${m[6] ?? '00'}`;
  return { value: `${date}T${time}${m[7] ? 'Z' : ''}`, allDay: false };
}

// "Name, 123 Street, City, ST 12345" → name + address; a location that
// starts with a street number (or has no comma) is an address alone.
export function splitLocation(location) {
  const loc = cleanText(location, 300);
  if (!loc) return { venue_name: null, venue_address: null };
  const parts = loc.split(',').map(p => p.trim()).filter(Boolean);
  if (parts.length >= 3 && !/^\d/.test(parts[0]) && /^\d/.test(parts[1])) {
    return { venue_name: parts[0], venue_address: parts.slice(1).join(', ') };
  }
  if (/^\d/.test(loc) || /\b[A-Z]{2}\s+\d{5}\b/.test(loc)) return { venue_name: null, venue_address: loc };
  // No street number anywhere: a place name ("Rackham Auditorium").
  return { venue_name: loc, venue_address: null };
}

function fromGoogle(url) {
  let params;
  try { params = new URL(url).searchParams; } catch { return null; }
  const title = cleanText(params.get('text'), 300);
  const [startRaw, endRaw] = String(params.get('dates') ?? '').split('/');
  const start = googleStamp(startRaw);
  if (!title || !start) return null;
  const end = googleStamp(endRaw);
  return {
    title,
    start_time: start.value,
    // An all-day Google end date is exclusive (the next day) — drop it
    // rather than stretch the event over two days.
    end_time: end && !end.allDay ? end.value : null,
    timezone: params.get('ctz') || null,
    description: cleanText(params.get('details')),
    ...splitLocation(params.get('location')),
  };
}

function fromOutlook(url) {
  let params;
  try { params = new URL(url).searchParams; } catch { return null; }
  const title = cleanText(params.get('subject'), 300);
  const start = params.get('startdt');
  if (!title || !start || !/^\d{4}-\d{2}-\d{2}/.test(start)) return null;
  const end = params.get('enddt');
  return {
    title,
    start_time: start,
    end_time: end && /^\d{4}-\d{2}-\d{2}T/.test(end) ? end : null,
    timezone: null,
    description: cleanText(params.get('body')),
    ...splitLocation(params.get('location')),
  };
}

export function extractCalendarLinks(html, pageUrl) {
  const page = unescapePage(html);
  const seen = new Set();
  const rows = [];
  const add = rec => {
    if (!rec) return;
    const key = `${rec.title.toLowerCase()}|${rec.start_time}`;
    if (seen.has(key)) return;
    seen.add(key);
    rows.push({
      ...rec,
      price_text: null,
      is_free: null,
      image_url: null,
      source_url: pageUrl,
    });
  };
  for (const m of page.matchAll(GOOGLE_RE)) add(fromGoogle(m[0]));
  for (const m of page.matchAll(OUTLOOK_RE)) add(fromOutlook(m[0]));
  if (!rows.length) return null;
  return { rows, confidence: 0.85, detectionTier: 'calendar_links', renderMode: 'http' };
}
