// Public Google Calendar adapter. Many small venues and community
// calendars publish their events as an embedded Google Calendar
// (<iframe src="https://calendar.google.com/calendar/embed?src=<id>">) —
// an iframe no HTML scan or LLM can read. Every public Google Calendar also
// serves its documented iCal feed at
//   https://calendar.google.com/calendar/ical/<id>/public/basic.ics
// so this adapter reads that feed instead (scrapers/lib/ics.js, which also
// expands recurring events). Verified live 2026-12-06 on the Detroit
// Literary Calendar (elijahsparkman.com/detroit-literary-calendar/): 48
// occurrences in the next 60 days from 650 VEVENTs.
//
// Also matches a source URL that is itself an .ics feed.
//
// renderMode 'shadow_api': the embedding page's own text never changes when
// the calendar does, so pipeline.js must not skip it on an unchanged page
// hash (the same reason Luma's calendar path uses it).

import { fetchHtml } from '../fetchRaw.js';
import { parseIcs } from '../../lib/ics.js';
import { splitLocation } from '../extract/calendarLinks.js';
import { marketTimezone } from '../../lib/exhibitions.js';

export const platform = 'google_calendar';

const EMBED_RE = /calendar\.google\.com\/calendar\/(?:u\/\d+\/)?embed\?[^"'\s<>]+/gi;
const MAX_CALENDARS = 3;

function isIcsUrl(url) {
  return /\.ics(\?|$)/i.test(url) || /calendar\.google\.com\/calendar\/ical\//i.test(url);
}

export function matches(url, html) {
  return isIcsUrl(url) || /calendar\.google\.com\/calendar\/(?:u\/\d+\/)?embed\?[^"'\s<>]*src=/i.test(String(html ?? ''));
}

// Calendar ids from every embed on the page (an embed can list several
// src= params). Holiday/contacts calendars Google adds by default are skipped.
export function embeddedCalendarIds(html) {
  const ids = new Set();
  const page = String(html ?? '').replace(/&amp;/g, '&').replace(/&#0?38;/g, '&');
  for (const m of page.matchAll(EMBED_RE)) {
    let params;
    try { params = new URL(`https://${m[0]}`).searchParams; } catch { continue; }
    for (const src of params.getAll('src')) {
      if (src && !/#holiday@|#contacts@|#weeknum@/i.test(src)) ids.add(src);
    }
  }
  return [...ids].slice(0, MAX_CALENDARS);
}

const icsUrlFor = id => `https://calendar.google.com/calendar/ical/${encodeURIComponent(id)}/public/basic.ics`;

const ONLINE_RE = /\b(zoom|google meet|meet\.google|livestream|virtual|online only|crowdcast)\b|^https?:\/\//i;

function firstLink(text) {
  const m = /https?:\/\/[^\s<>"')\]]+/i.exec(String(text ?? ''));
  if (!m) return null;
  const url = m[0].replace(/[.,;]+$/, '');
  return /zoom\.us|meet\.google|calendar\.google/i.test(url) ? null : url;
}

const slug = s => String(s ?? '').replace(/@.*$/, '').replace(/[^a-z0-9]+/gi, '').slice(0, 40) || 'event';

function toRow(ev, pageUrl) {
  if (!ev.title || !ev.location || ONLINE_RE.test(ev.location)) return null;
  const { venue_name, venue_address } = splitLocation(ev.location);
  if (!venue_name && !venue_address) return null;
  // One stable, unique source_url per occurrence, anchored on the page the
  // calendar is published on (a recurring series shares a UID).
  const occurrence = ev.start.replace(/[^0-9]/g, '').slice(0, 12);
  return {
    title: ev.title,
    description: ev.description ? ev.description.slice(0, 1000) : null,
    start_time: ev.start,
    end_time: ev.end,
    timezone: ev.timezone,
    venue_name,
    venue_address,
    price_text: null,
    is_free: /\bfree\b/i.test(`${ev.title} ${ev.description ?? ''}`) ? 'true' : null,
    image_url: null,
    ticket_url: ev.url || firstLink(ev.description) || pageUrl,
    external_id: `${ev.uid ?? slug(ev.title)}:${occurrence}`,
    source_url: `${pageUrl.split('#')[0]}#event-${slug(ev.uid ?? ev.title)}-${occurrence}`,
  };
}

export async function extract(html, url) {
  const feeds = isIcsUrl(url) ? [{ text: html, pageUrl: url }] : [];
  if (!feeds.length) {
    for (const id of embeddedCalendarIds(html)) {
      try {
        const res = await fetchHtml(icsUrlFor(id), { timeoutMs: 30_000 });
        if (res.ok && res.html.includes('BEGIN:VCALENDAR')) feeds.push({ text: res.html, pageUrl: url });
        else console.warn(`[googleCalendar] ${id}: feed not public (HTTP ${res.status})`);
      } catch (err) {
        console.warn(`[googleCalendar] ${id}: ${err.message}`);
      }
    }
  }
  if (!feeds.length) return null;

  const rows = [];
  for (const { text, pageUrl } of feeds) {
    const { events } = parseIcs(text, { defaultTimezone: marketTimezone('nyc') });
    for (const ev of events) {
      const row = toRow(ev, pageUrl);
      if (row) rows.push(row);
    }
  }
  return rows.length ? { rows, confidence: 0.85, detectionTier: 'platform_adapter', renderMode: 'shadow_api' } : null;
}
