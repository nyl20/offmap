// WordPress "The Events Calendar" (Tribe) adapter. Any WordPress site
// running the plugin serves every upcoming event, fully structured, from
// {site}/wp-json/tribe/events/v1/events — read through the shared
// scrapers/lib/tribeEvents.js helper (already used by easternmarket.js).
// Common among independent bookstores, venues and nonprofits on WordPress,
// so it's matched by markup rather than hostname.

import { load } from 'cheerio';
import { fetchTribeEvents } from '../../lib/tribeEvents.js';

export const platform = 'tribe_events';

export function matches(url, html) {
  return /tribe-events|\/wp-json\/tribe\/events\/v1/i.test(String(html ?? ''));
}

function decodeHtml(html) {
  if (!html) return null;
  const text = load(`<div>${html}</div>`)('div').text().replace(/\s+/g, ' ').trim();
  return text || null;
}

// The WordPress REST root the page advertises (<link rel="https://api.w.org/">)
// handles sites installed in a subdirectory; the page's origin otherwise.
function siteBase(html, url) {
  const m = /<link[^>]+rel=["']https:\/\/api\.w\.org\/["'][^>]+href=["']([^"']+)["']/i.exec(html)
    ?? /<link[^>]+href=["']([^"']+)["'][^>]+rel=["']https:\/\/api\.w\.org\/["']/i.exec(html);
  if (m) return m[1].replace(/\/wp-json\/?$/, '').replace(/\/$/, '');
  return new URL(url).origin;
}

function venueAddress(v) {
  if (!v?.address) return null;
  const region = [v.stateprovince || v.state || v.province, v.zip].filter(Boolean).join(' ');
  return [v.address, v.city, region].filter(Boolean).join(', ');
}

// Tribe's utc_start_date is "YYYY-MM-DD HH:MM:SS" in UTC.
function utcIso(value) {
  return value ? `${String(value).replace(' ', 'T')}Z` : null;
}

export async function extract(html, url) {
  const events = await fetchTribeEvents(siteBase(html, url), { maxPages: 5 });
  if (!events.length) return null;

  const rows = events.map(e => {
    const title = decodeHtml(e.title);
    const start = e.all_day ? e.start_date?.slice(0, 10) : utcIso(e.utc_start_date);
    if (!title || !start) return null;
    const cost = String(e.cost ?? '').trim();
    return {
      title,
      description: decodeHtml(e.description)?.slice(0, 1000) ?? null,
      start_time: start,
      end_time: e.all_day ? null : utcIso(e.utc_end_date),
      timezone: e.timezone || null,
      venue_name: decodeHtml(e.venue?.venue) ?? null,
      venue_address: venueAddress(e.venue),
      price_text: cost || null,
      is_free: /^free$/i.test(cost) ? 'true' : cost ? 'false' : null,
      tags: (e.categories ?? []).map(c => c.name).filter(Boolean),
      image_url: e.image?.url ?? null,
      ticket_url: e.website || null,
      external_id: e.id != null ? String(e.id) : null,
      source_url: e.url ?? url,
    };
  }).filter(Boolean);

  return rows.length ? { rows, confidence: 0.9, detectionTier: 'platform_adapter', renderMode: 'http' } : null;
}
