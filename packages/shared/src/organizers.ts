import type { AudienceSize, EventFrequency, OrganizerRow, OrganizerType } from '@offmap/db';

// Option lists for the organizer application / profile editor. Values match
// the CHECK constraints in supabase/migrations/20261206000000_add_organizers.sql.

export const ORGANIZER_TYPES: { id: OrganizerType; label: string; hint: string }[] = [
  { id: 'promoter_collective', label: 'Promoter / collective', hint: 'Parties, series, pop-ups' },
  { id: 'musician_dj', label: 'Musician / DJ / band', hint: 'Your own shows and sets' },
  { id: 'venue_business', label: 'Venue or business', hint: 'Bar, shop, café, studio, club' },
  { id: 'gallery_museum', label: 'Gallery / museum', hint: 'Openings, exhibitions, talks' },
  { id: 'nonprofit_community', label: 'Nonprofit / community group', hint: 'Meetups, workshops, clean-ups' },
  { id: 'brand', label: 'Brand', hint: 'Launches, activations, markets' },
  { id: 'other', label: 'Something else', hint: '' },
];

export const EVENT_FREQUENCY_OPTIONS: { id: EventFrequency; label: string }[] = [
  { id: 'one_off', label: 'Just one event for now' },
  { id: 'monthly', label: 'About once a month' },
  { id: 'few_per_month', label: 'A few times a month' },
  { id: 'weekly_plus', label: 'Weekly or more' },
];

export const AUDIENCE_SIZE_OPTIONS: { id: AudienceSize; label: string }[] = [
  { id: 'under_50', label: 'Under 50' },
  { id: '50_200', label: '50–200' },
  { id: '200_1000', label: '200–1,000' },
  { id: '1000_plus', label: '1,000+' },
];

export const TICKETING_PLATFORM_OPTIONS = [
  'Eventbrite',
  'DICE',
  'Resident Advisor',
  'Partiful',
  'Posh',
  'Luma',
  'Shotgun',
  'Venue box office',
  'Instagram DMs / door only',
  'Free — no tickets',
] as const;

export function organizerTypeLabel(type: OrganizerType): string {
  return ORGANIZER_TYPES.find((t) => t.id === type)?.label ?? 'Organizer';
}

// ================================================================ socials ===

export type SocialPlatformId =
  | 'instagram'
  | 'tiktok'
  | 'website'
  | 'soundcloud'
  | 'spotify'
  | 'youtube'
  | 'bandcamp'
  | 'facebook';

type SocialField = keyof Pick<
  OrganizerRow,
  | 'instagram_handle'
  | 'tiktok_handle'
  | 'website_url'
  | 'soundcloud_url'
  | 'spotify_url'
  | 'youtube_url'
  | 'bandcamp_url'
  | 'facebook_url'
>;

export type SocialPlatform = {
  id: SocialPlatformId;
  label: string;
  field: SocialField;
  /** 'handle' fields store a bare handle; 'url' fields a full https URL. */
  kind: 'handle' | 'url';
  placeholder: string;
  /** Hostnames a pasted URL must match (url kind only; website accepts any). */
  hosts?: string[];
};

export const SOCIAL_PLATFORMS: SocialPlatform[] = [
  { id: 'instagram', label: 'Instagram', field: 'instagram_handle', kind: 'handle', placeholder: '@yourhandle' },
  { id: 'tiktok', label: 'TikTok', field: 'tiktok_handle', kind: 'handle', placeholder: '@yourhandle' },
  { id: 'website', label: 'Website', field: 'website_url', kind: 'url', placeholder: 'https://…' },
  { id: 'soundcloud', label: 'SoundCloud', field: 'soundcloud_url', kind: 'url', placeholder: 'https://soundcloud.com/…', hosts: ['soundcloud.com'] },
  { id: 'spotify', label: 'Spotify', field: 'spotify_url', kind: 'url', placeholder: 'https://open.spotify.com/artist/…', hosts: ['open.spotify.com', 'spotify.com'] },
  { id: 'youtube', label: 'YouTube', field: 'youtube_url', kind: 'url', placeholder: 'https://youtube.com/@…', hosts: ['youtube.com', 'youtu.be'] },
  { id: 'bandcamp', label: 'Bandcamp', field: 'bandcamp_url', kind: 'url', placeholder: 'https://you.bandcamp.com', hosts: ['bandcamp.com'] },
  { id: 'facebook', label: 'Facebook', field: 'facebook_url', kind: 'url', placeholder: 'https://facebook.com/…', hosts: ['facebook.com', 'fb.com'] },
];

const HANDLE_PATTERN = /^[A-Za-z0-9._]{1,30}$/;

// This package is compiled without the DOM lib (it's shared with React
// Native), but WHATWG URL exists at runtime in browsers, Node and Hermes.
type MinimalUrl = { hostname: string; pathname: string; protocol: string; toString(): string };
const UrlCtor = (globalThis as unknown as { URL: new (input: string) => MinimalUrl }).URL;

/**
 * Accepts "@name", "name", or a pasted profile URL
 * ("https://www.instagram.com/name/?hl=en") and returns the bare handle, or
 * null if it isn't one. Returns '' for empty input.
 */
export function normalizeSocialHandle(input: string, platform: 'instagram' | 'tiktok'): string | null {
  let value = input.trim();
  if (!value) return '';
  const host = platform === 'instagram' ? 'instagram.com' : 'tiktok.com';
  if (/^https?:\/\//i.test(value) || value.toLowerCase().includes(host)) {
    try {
      const url = new UrlCtor(/^https?:\/\//i.test(value) ? value : `https://${value}`);
      if (!url.hostname.replace(/^www\./, '').endsWith(host)) return null;
      value = url.pathname.split('/').filter(Boolean)[0] ?? '';
    } catch {
      return null;
    }
  }
  value = value.replace(/^@/, '');
  return HANDLE_PATTERN.test(value) ? value : null;
}

/** Returns a normalized https URL, '' for empty input, or null if invalid / wrong site. */
export function normalizeSocialUrl(input: string, hosts?: string[]): string | null {
  const value = input.trim();
  if (!value) return '';
  try {
    const url = new UrlCtor(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    if (!url.hostname.includes('.')) return null;
    if (hosts && !hosts.some((h) => url.hostname.replace(/^www\./, '').endsWith(h))) return null;
    url.protocol = 'https:';
    return url.toString();
  } catch {
    return null;
  }
}

export function socialUrl(platform: SocialPlatform, value: string): string {
  if (platform.kind === 'url') return value;
  return platform.id === 'instagram' ? `https://instagram.com/${value}` : `https://www.tiktok.com/@${value}`;
}

export type OrganizerSocialLink = { id: SocialPlatformId; label: string; url: string; display: string };

/** The organizer's filled-in social links, in display order. */
export function organizerSocialLinks(org: Partial<Pick<OrganizerRow, SocialField>>): OrganizerSocialLink[] {
  const links: OrganizerSocialLink[] = [];
  for (const platform of SOCIAL_PLATFORMS) {
    const value = org[platform.field];
    if (!value) continue;
    links.push({
      id: platform.id,
      label: platform.label,
      url: socialUrl(platform, value),
      display: platform.kind === 'handle' ? `@${value}` : value.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''),
    });
  }
  return links;
}

// =================================================================== misc ===

export const ORGANIZER_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

/** Fixed routes under /organizer/ — mirrored in the organizers.slug CHECK constraint. */
export const RESERVED_ORGANIZER_SLUGS = ['apply', 'profile', 'events', 'new', 'edit', 'admin', 'dashboard', 'settings'];

export function organizerSlugFromName(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}

/** Port of data/ingestion/scrapers/utils.js normalizeText — keep in sync (insert_event dedups on it). */
export function normalizeEventTitle(str: string | null | undefined): string | null {
  if (!str) return null;
  const out = str
    .toLowerCase()
    .replace(/['’‘"“”]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return out || null;
}

/** Port of data/ingestion/scrapers/utils.js buildSearchText. */
export function buildEventSearchText(...parts: (string | string[] | null | undefined)[]): string | null {
  const joined = parts
    .flat()
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  return joined || null;
}

export const ORGANIZER_SOURCE_NAME = 'organizer';

// ============================================================ time zones ===
// Organizers type wall-clock times for the event's market ("8pm in NYC"),
// regardless of where their browser is. These convert between a
// <input type="datetime-local"> value ("2026-12-10T20:00") in `timeZone` and
// a UTC ISO string, DST-correct, with no date library.

function zoneOffsetMinutes(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - date.getTime()) / 60000);
}

export function zonedLocalToUtcIso(local: string, timeZone: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(local);
  if (!m) return null;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  const first = zoneOffsetMinutes(new Date(wall), timeZone);
  let ts = wall - first * 60000;
  const second = zoneOffsetMinutes(new Date(ts), timeZone);
  if (second !== first) ts = wall - second * 60000;
  return new Date(ts).toISOString();
}

export function utcIsoToZonedLocal(iso: string, timeZone: string): string {
  const d = new Date(iso);
  return new Date(d.getTime() + zoneOffsetMinutes(d, timeZone) * 60000).toISOString().slice(0, 16);
}

// ============================================================ music embed ===

const URLSearchParamsCtor = (globalThis as unknown as {
  URLSearchParams: new (init: Record<string, string>) => { toString(): string };
}).URLSearchParams;

export type MusicEmbed = { provider: 'spotify' | 'soundcloud'; src: string; height: number };

/**
 * Embeddable player for an organizer's Spotify (artist/album/track/playlist)
 * or SoundCloud link, or null. Spotify wins when both are set.
 */
export function musicEmbed(
  org: Pick<OrganizerRow, 'spotify_url' | 'soundcloud_url'>,
  opts: { compact?: boolean; color?: string } = {}
): MusicEmbed | null {
  if (org.spotify_url) {
    const m = /open\.spotify\.com\/(?:intl-[a-z-]+\/)?(artist|album|track|playlist|show|episode)\/([A-Za-z0-9]+)/.exec(org.spotify_url);
    if (m) {
      return {
        provider: 'spotify',
        src: `https://open.spotify.com/embed/${m[1]}/${m[2]}?utm_source=offmap&theme=0`,
        height: opts.compact ? 152 : 352,
      };
    }
  }
  if (org.soundcloud_url && /soundcloud\.com\/[^/]+/.test(org.soundcloud_url)) {
    const params = new URLSearchParamsCtor({
      url: org.soundcloud_url,
      color: opts.color ?? '#a874d8',
      auto_play: 'false',
      hide_related: 'true',
      show_comments: 'false',
      show_user: 'true',
      show_reposts: 'false',
      visual: 'false',
    });
    return {
      provider: 'soundcloud',
      src: `https://w.soundcloud.com/player/?${params.toString()}`,
      height: opts.compact ? 166 : 300,
    };
  }
  return null;
}
