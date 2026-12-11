import { addDays, dayKey, eventInterval, type TimedEvent } from '@offmap/shared';

// "Add to calendar" with no dependency: an .ics file (Apple Calendar,
// Outlook, and anything else that opens one) and a Google Calendar link.

export type CalendarEvent = TimedEvent & {
  id: number;
  title: string;
  description?: string | null;
  location?: string | null;
  url?: string | null;
};

// Events with no end time get this long in the calendar.
const DEFAULT_DURATION_MS = 2 * 60 * 60 * 1000;

function utcStamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function dateStamp(key: string): string {
  return key.replace(/-/g, '');
}

/** All-day rows and shows go in as whole days; everything else as times. */
function span(event: CalendarEvent, timeZone: string): { allDay: true; from: string; to: string } | { allDay: false; from: string; to: string } {
  const iv = eventInterval(event, timeZone);
  const isShow = (event.kind ?? event.event_kind) === 'exhibition';
  if (iv.allDay || isShow) {
    const first = dayKey(iv.start, timeZone);
    // DTEND for dates is exclusive. Open-ended shows: just the opening day.
    const last = Number.isFinite(iv.end) ? dayKey(iv.end - 1, timeZone) : first;
    return { allDay: true, from: dateStamp(first), to: dateStamp(addDays(last < first ? first : last, 1)) };
  }
  const hasEnd = (event.endTime ?? event.end_time) != null;
  return { allDay: false, from: utcStamp(iv.start), to: utcStamp(hasEnd ? iv.end : iv.start + DEFAULT_DURATION_MS) };
}

function escapeText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

// Lines over 75 octets must be folded (RFC 5545 §3.1).
function fold(line: string): string {
  const out: string[] = [];
  for (let i = 0; i < line.length; i += 73) out.push((i ? ' ' : '') + line.slice(i, i + 73));
  return out.join('\r\n');
}

export function buildIcs(event: CalendarEvent, timeZone: string): string {
  const s = span(event, timeZone);
  const description = [event.description?.trim(), event.url].filter(Boolean).join('\n\n');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//OFFMAP//Events//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:offmap-event-${event.id}@offmap`,
    `DTSTAMP:${utcStamp(Date.now())}`,
    s.allDay ? `DTSTART;VALUE=DATE:${s.from}` : `DTSTART:${s.from}`,
    s.allDay ? `DTEND;VALUE=DATE:${s.to}` : `DTEND:${s.to}`,
    `SUMMARY:${escapeText(event.title)}`,
    ...(event.location ? [`LOCATION:${escapeText(event.location)}`] : []),
    ...(description ? [`DESCRIPTION:${escapeText(description)}`] : []),
    ...(event.url ? [`URL:${event.url}`] : []),
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(fold).join('\r\n') + '\r\n';
}

export function downloadIcs(event: CalendarEvent, timeZone: string) {
  const blob = new Blob([buildIcs(event, timeZone)], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${event.title.replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'event'}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function googleCalendarUrl(event: CalendarEvent, timeZone: string): string {
  const s = span(event, timeZone);
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: event.title,
    dates: `${s.from}/${s.to}`,
    ...(event.location ? { location: event.location } : {}),
    details: [event.description?.trim().slice(0, 600), event.url].filter(Boolean).join('\n\n'),
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}
