import dns from 'node:dns/promises';
import { websiteHost } from './blocked-websites.js';

// Closed-venue detection from a venue's own website (2026-12-08).
//
// Measured on the 866 displayed places with a website and no live events:
// closing notices on the venue's own site were 6/6 real closures; ~7 domains
// had lapsed and now serve casino/slot spam; 17 domains no longer resolve
// (noisier: Grey Art Gallery was renamed and moved, not closed); 404s on deep
// links were mostly link rot. So every website signal only queues a review
// flag (venue_closure_flags); a person closes the venue with
// `npm run set-venue-closed`. The one automatic action is clearing a
// hijacked/parked domain's link, logo and spam description, which is wrong
// whether or not the place is still open.
//
// Venues with live events are skipped: upcoming events are proof of life.
// Google Places businessStatus is the planned strong signal that can close a
// venue automatically — see docs/google-places-plan.md.

export const RECHECK_DAYS = 90;
const FETCH_TIMEOUT_MS = 15_000;
const CONCURRENCY = 12;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36';

// Sites a venue merely has a profile on: fetching them says nothing about
// whether the venue is open. (Store platforms like Big Cartel are NOT here:
// a store there is the venue's own site, and a reassigned store is a signal.)
const PROFILE_HOSTS = /(^|\.)(facebook|instagram|twitter|x|tiktok|linktr|etsy|discogs|eventbrite|yelp|google)\.(com|ee|site)$/;

// Lapsed domain bought by gambling spammers. Matched against title/meta
// only, and only when the page also doesn't mention the venue.
const SPAM_RE = /\b(casino|slots?|slot\d+|gacor|togel|judi|sbobet|baccarat|poker online|betting|8xbet|williamhill|xoilac|bóng đá|situs|daftar|jackpot|bonus deposit)\b/i;
const PARKED_RE = /\b(domain (name )?(is|may be) for sale|buy this domain|this domain is (for sale|parked)|domain parking|hugedomains|afternic|sedo domain)\b/i;
const PARKED_HOSTS = /(^|\.)(hugedomains|sedo|dan|afternic|godaddy|parkingcrew|bodis)\.(com|net)$/;
const BOT_WALL_RE = /captcha|just a moment|attention required|access denied|are you a robot|security check/i;

// Closing notices. Each must read as the PLACE closing, not a show ending or
// a holiday: matches preceded by exhibition/show/season/today etc. are dropped.
const CLOSED_PATTERNS = [
  /\b(permanently closed|closed permanently|closed for good|closing for good)\b/i,
  /\bclosed (its|it's|our|their) doors\b/i,
  /\b(have|has) (officially |now |sadly |permanently )?closed (the|our) (gallery|shop|store|bookstore|space|museum|studio|location|storefront)\b/i,
  /\b(gallery|shop|store|bookstore|space|museum|studio) has (officially |now |sadly |permanently )?closed\b/i,
  /\bhas closed (its|it's) (physical )?(location|space|storefront|doors)\b/i,
  /\bthank you for \d+ (wonderful |amazing |great )?years\b/i,
  /\bafter \d+ (wonderful |amazing |great )?years[^.]{0,60}\b(closed|closing|close)\b/i,
  /\bfinal day of business\b/i,
];
const NOT_A_CLOSURE_RE = /\b(exhibition|exhibit|show|installation|registration|sale|season|holiday|holidays|today|tonight|early|temporarily|for the day|weekend|renovation|construction|winter|summer)\b[^.]{0,40}$/i;

const STOP = new Set(['the', 'and', 'of', 'at', 'in', 'on', 'for', 'shop', 'store', 'gallery', 'galleries', 'studio', 'studios', 'books', 'bookstore', 'records', 'museum', 'art', 'arts', 'center', 'centre', 'company', 'inc', 'llc', 'nyc', 'new', 'york', 'brooklyn', 'detroit', 'house', 'space', 'project', 'projects', 'collective']);

function distinctiveWords(name) {
  return (name ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(w => w.length > 2 && !STOP.has(w));
}

function pageText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&#39;|&rsquo;/g, "'").replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
}

const metaContent = (html, re) => (html.match(re)?.[1] ?? '').trim();

async function fetchPage(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { redirect: 'follow', signal: controller.signal, headers: { 'User-Agent': UA, Accept: 'text/html' } });
    return { res, html: (await res.text()).slice(0, 400_000) };
  } finally {
    clearTimeout(timer);
  }
}

export function findClosingNotice(text, venueName) {
  for (const re of CLOSED_PATTERNS) {
    const m = re.exec(text);
    if (m && !NOT_A_CLOSURE_RE.test(text.slice(Math.max(0, m.index - 60), m.index))) {
      return text.slice(Math.max(0, m.index - 80), m.index + m[0].length + 80).trim();
    }
  }
  // "HB381 has closed." — the venue's own name right before "has closed".
  for (const w of distinctiveWords(venueName)) {
    const m = new RegExp(`\\b${w}[\\w'’ ]{0,25} has (officially |now |sadly )?closed\\b`, 'i').exec(text);
    if (m && !NOT_A_CLOSURE_RE.test(text.slice(Math.max(0, m.index - 60), m.index))) {
      return text.slice(Math.max(0, m.index - 40), m.index + m[0].length + 80).trim();
    }
  }
  return null;
}

/**
 * Looks at one venue's website. Returns { signals: [{signal, detail, url}] },
 * empty when nothing suggests the venue closed (including when the site
 * couldn't be judged: profiles, bot walls, timeouts, 5xx).
 */
export async function checkVenueWebsite(venue) {
  const url = venue.website_url;
  const signals = [];
  const flag = (signal, detail) => signals.push({ signal, detail: String(detail).slice(0, 500), url });

  let parsed;
  try { parsed = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`); } catch { return { signals, skipped: 'bad_url' }; }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  if (PROFILE_HOSTS.test(host)) return { signals, skipped: 'profile_site' };
  const isRoot = parsed.pathname === '/' || parsed.pathname === '';

  try {
    await dns.lookup(parsed.hostname);
  } catch (err) {
    if (err.code === 'ENOTFOUND') flag('website_dead', `domain ${parsed.hostname} does not resolve`);
    return { signals };
  }

  let res, html;
  try {
    ({ res, html } = await fetchPage(parsed));
  } catch (err) {
    // A failed TLS handshake usually means the hosting platform dropped the
    // domain (and its certificate); plain HTTP then shows what's left, e.g.
    // Big Cartel's 409 for a detached custom domain.
    const code = String(err.cause?.code ?? err.message);
    if (parsed.protocol !== 'https:' || !/SSL|TLS|CERT/i.test(code)) {
      return { signals, skipped: 'fetch_failed' }; // timeouts/refused: too often transient
    }
    try {
      ({ res, html } = await fetchPage(new URL(parsed.href.replace(/^https:/, 'http:'))));
    } catch {
      return { signals, skipped: 'fetch_failed' };
    }
  }

  const finalHost = websiteHost(res.url) ?? host;
  // A custom domain a store platform has detached answers 409 (Technical
  // Equipment Supply on Big Cartel); 404/410 at the root means no site.
  // Deep-link 404s are ignored: usually the venue reorganised its site.
  if (isRoot && [404, 409, 410].includes(res.status)) {
    flag('website_dead', `home page returns HTTP ${res.status}`);
    return { signals };
  }
  if (res.status >= 400) return { signals, skipped: `http_${res.status}` };

  const text = pageText(html);
  const title = metaContent(html, /<title[^>]*>([^<]*)/i);
  const siteName = metaContent(html, /property=["']og:site_name["'][^>]*content=["']([^"']+)/i);
  const metaDesc = metaContent(html, /name=["']description["'][^>]*content=["']([^"']+)/i);
  const words = distinctiveWords(venue.name);
  const compactName = words.join('');
  const identity = `${title} ${siteName} ${finalHost} ${text.slice(0, 5000)}`.toLowerCase();
  const mentionsVenue = words.length === 0
    || words.some(w => identity.includes(w))
    || (compactName.length >= 5 && finalHost.replace(/[^a-z0-9]/g, '').includes(compactName));

  if (PARKED_HOSTS.test(finalHost) || PARKED_RE.test(`${title} ${text.slice(0, 3000)}`)) {
    flag('domain_parked', `parked/for-sale page${finalHost !== host ? ` at ${finalHost}` : ''}: ${title}`);
    return { signals };
  }
  if (!mentionsVenue && SPAM_RE.test(`${title} ${siteName} ${metaDesc}`)) {
    flag('domain_hijacked', `title: ${title || siteName || metaDesc}`);
    return { signals };
  }

  const notice = findClosingNotice(text, venue.name);
  if (notice) flag('closed_text', notice);

  if (!mentionsVenue && isRoot && title && !BOT_WALL_RE.test(title)) {
    flag('website_mismatch', `site is now "${title}"${finalHost !== host ? ` (redirects to ${finalHost})` : ''}`);
  }
  return { signals };
}

async function columnsReady(db) {
  const { error } = await db.from('venues').select('closure_checked_at, permanently_closed_at').limit(1);
  if (error) throw new Error('Apply supabase/migrations/20261218000000_add_venue_closure.sql first.');
}

async function fetchDueVenues(db, { ids, limit, recheckDays }) {
  const cutoff = new Date(Date.now() - recheckDays * 86_400_000).toISOString();
  const rows = [];
  for (let from = 0; ; from += 1000) {
    let q = db.from('venues')
      .select('id, name, city, website_url, image_url, description, closure_checked_at')
      .is('permanently_closed_at', null)
      .not('website_url', 'is', null);
    q = ids?.length
      ? q.in('id', ids)
      : q.eq('can_display', true).eq('is_host_only', false).eq('live_event_count', 0)
          .or(`closure_checked_at.is.null,closure_checked_at.lt.${cutoff}`);
    const { data, error } = await q.order('closure_checked_at', { ascending: true, nullsFirst: true }).order('id')
      .range(from, from + 999);
    if (error) throw new Error(`closure candidates lookup failed: ${error.message}`);
    rows.push(...data);
    if (data.length < 1000 || (limit && rows.length >= limit)) break;
  }
  return limit ? rows.slice(0, limit) : rows;
}

async function recordSignal(db, venue, s) {
  const { data: existing, error: selErr } = await db.from('venue_closure_flags')
    .select('id').eq('venue_id', venue.id).eq('signal', s.signal).eq('status', 'open').limit(1);
  if (selErr) throw new Error(`venue_closure_flags lookup failed: ${selErr.message}`);
  if (existing.length) return false;
  const { error } = await db.from('venue_closure_flags').insert({ venue_id: venue.id, ...s });
  if (error && error.code !== '23505') throw new Error(`venue_closure_flags insert failed: ${error.message}`);

  if (s.signal === 'domain_hijacked' || s.signal === 'domain_parked') {
    const host = websiteHost(s.url);
    const patch = { website_url: null };
    if (venue.image_url?.includes(`logo.dev/${host}`)) patch.image_url = null;
    if (venue.description && SPAM_RE.test(venue.description)) patch.description = null;
    const { error: upErr } = await db.from('venues').update(patch).eq('id', venue.id);
    if (upErr) throw new Error(`clearing hijacked website on venue ${venue.id} failed: ${upErr.message}`);
  }
  return true;
}

/**
 * Checks venues due for a closure check (displayed places, no live events,
 * not checked in `recheckDays`), records review flags, stamps
 * closure_checked_at. `ids` checks exactly those venues regardless of state.
 */
export async function checkVenueClosures(db, { ids = null, limit = null, recheckDays = RECHECK_DAYS, dryRun = false } = {}) {
  await columnsReady(db);
  const venues = await fetchDueVenues(db, { ids, limit, recheckDays });
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < venues.length) {
      const venue = venues[next++];
      const { signals, skipped } = await checkVenueWebsite(venue).catch(err => ({ signals: [], skipped: `error: ${err.message}` }));
      results.push({ venue, signals, skipped });
    }
  }));

  const flagged = results.filter(r => r.signals.length);
  let newFlags = 0;
  if (!dryRun) {
    for (const r of flagged) for (const s of r.signals) if (await recordSignal(db, r.venue, s)) newFlags++;
    const checkedIds = results.map(r => r.venue.id);
    for (let i = 0; i < checkedIds.length; i += 200) {
      const { error } = await db.from('venues').update({ closure_checked_at: new Date().toISOString() })
        .in('id', checkedIds.slice(i, i + 200));
      if (error) throw new Error(`closure_checked_at update failed: ${error.message}`);
    }
  }
  return { checked: results.length, flagged, newFlags };
}

export async function listOpenClosureFlags(db) {
  const { data, error } = await db.from('venue_closure_flags')
    .select('id, venue_id, signal, detail, url, detected_at, venues(name, city, can_display, live_event_count)')
    .eq('status', 'open').order('detected_at');
  if (error) throw new Error(`venue_closure_flags lookup failed: ${error.message}`);
  return data;
}
