import { getDb } from './supabase.js';

// Domains that must never be attached to a venue again: ones whose
// registration lapsed and that now serve casino/slot spam or a for-sale
// page. They come from venue_closure_flags (domain_hijacked / domain_parked,
// any status except 'dismissed'), written by audit-venue-closures. Without
// this, upsert_venue's `website_url = coalesce(venues.website_url, excluded…)`
// refills a cleared link from the OSM tag on the next scrape, and
// local-spots' enrichVenue pulls the spam page's text and logo back in.

export function websiteHost(url) {
  if (!url) return null;
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

let cached = null;

/** Set of blocked hostnames (no "www."). Loaded once per process. */
export function loadBlockedWebsiteHosts(db = getDb()) {
  cached ??= (async () => {
    const { data, error } = await db
      .from('venue_closure_flags')
      .select('url')
      .in('signal', ['domain_hijacked', 'domain_parked'])
      .neq('status', 'dismissed');
    if (error) {
      // Table missing = 20261218000000_add_venue_closure.sql not applied yet.
      console.warn(`[blocked-websites] could not load blocked domains (${error.message}); none blocked this run`);
      return new Set();
    }
    return new Set(data.map(r => websiteHost(r.url)).filter(Boolean));
  })();
  return cached;
}

export async function isBlockedWebsite(url, db) {
  const host = websiteHost(url);
  if (!host) return false;
  return (await loadBlockedWebsiteHosts(db)).has(host);
}
