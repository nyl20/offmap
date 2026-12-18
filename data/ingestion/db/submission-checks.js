// Automatic checks + enrichment for community submissions (the /suggest
// form, web + mobile). For each pending row this answers "is it real, is it
// in a market we cover, is it already on the map?" and drafts the listing
// the admin approves on /admin/submissions — the submitter's own words win,
// and every field we add says where it came from.
//
//   checkSubmission(db, row, opts)  → review_data (pure read; writes nothing)
//   runSubmissionChecks(db, opts)   → checks due rows, writes review_data
//   followUpApprovedSubmissions(db) → after approval: registers the venue's
//                                     events/booking page as a candidate
//                                     event source
//
// CLI: pipelines/check-submissions.js. Runner: 'submission-checks' and
// 'submission-follow-up' stages. Schema: 20261227000000_community_submission_review.sql.

import { load } from 'cheerio';

import { geocodeAddress, buildGeocodeQuery, searchPoiByName, reverseGeocodeContext } from '../geocoding/mapbox.js';
import { MARKETS, MARKET_SLUGS, inBbox } from '../config/markets.js';
import { fetchHtml } from '../scrapers/genericurl/fetchRaw.js';
import { findAddressInText, findSiteNameFromTitle } from '../scrapers/genericurl/extract/siteAddress.js';
import { enrichVenue, looksRelevant } from '../scrapers/local-spots/enrichVenue.js';
import { classify, CATEGORIES } from '../scrapers/classify.js';
import { venueKindCorrection } from '../scrapers/venue-kind.js';
import { isIrrelevantVenueName, splitUSAddress, looksLikeSameVenue, validateImageUrl } from '../scrapers/utils.js';
import { checkVenueWebsite } from './venue-closure.js';
import { isBlockedWebsite, websiteHost } from './blocked-websites.js';
import { isGenericName, mapboxHoursToOsm } from './venue-bare-enrich.js';
import { isSamePlace, poiSaysHostOnly } from './venue-poi-type.js';
import { insertSource, getSourceByUrl } from './eventSources.js';

export const REVIEW_DATA_VERSION = 1;

// Links that identify a post or profile, not the place's own website.
const SOCIAL_HOSTS = /(^|\.)(facebook|instagram|twitter|x|yelp|tripadvisor|google|goo|linktr|tiktok|squareup|eventbrite|lu|partiful|dice|ra|meetup|allevents)\.(com|ee|site|gl|ma|fm|co)$/;
// Pages that list programming: what we register as an event source.
const EVENTS_LINK_RE = /\b(events?|calendar|classes|workshops?|programs?|programming|book[- ]?online|schedule|whats[- ]?on|exhibitions?|happenings)\b/i;
const DUPLICATE_RADIUS_M = 120;
const SAME_DOMAIN_RADIUS_M = 3000;

// ── small helpers ──────────────────────────────────────────────────────────

function normalizeUrl(raw) {
  if (!raw) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|y_source|fbclid|gclid|igsh)/i.test(k)) u.searchParams.delete(k);
    u.hash = '';
    return u;
  } catch {
    return null;
  }
}

function siteRoot(u) {
  return `${u.protocol}//${u.hostname}/`;
}

function metersBetween(lat1, lng1, lat2, lng2) {
  const toRad = d => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

const STREET_ABBREV = {
  avenue: 'ave', av: 'ave', street: 'st', road: 'rd', boulevard: 'blvd', place: 'pl', drive: 'dr',
  lane: 'ln', court: 'ct', parkway: 'pkwy', square: 'sq', terrace: 'ter', highway: 'hwy',
  west: 'w', east: 'e', north: 'n', south: 's',
};

// "45-18 Skillman Avenue" and "4518 Skillman Ave" → "4518 skillman".
// Queens hyphenated house numbers are the same building with or without the
// hyphen; sites and Mapbox disagree about it all the time.
export function addressKey(text) {
  if (!text) return null;
  const first = String(text).split(',')[0].toLowerCase()
    .replace(/(\d+)-(\d+)/, '$1$2')
    .replace(/(\d+)(st|nd|rd|th)\b/g, '$1')
    .replace(/[^a-z0-9 ]+/g, ' ');
  const tokens = first.split(/\s+/).filter(Boolean).map(t => STREET_ABBREV[t] ?? t);
  if (!/^\d+[a-z]?$/.test(tokens[0] ?? '')) return null;
  const street = tokens.slice(1).find(t => !['w', 'e', 'n', 's'].includes(t));
  return street ? `${tokens[0]} ${street}` : null;
}

function pageText(html) {
  if (!html) return '';
  const $ = load(html);
  $('script, style, noscript, svg').remove();
  return $('body').text().replace(/\s+/g, ' ').trim();
}

function pageTitle(html) {
  const m = String(html ?? '').match(/<title[^>]*>([^<]*)/i);
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}

function isWixOrJsShell(html, text) {
  return /wix\.com|wixstatic|squarespace-cdn|static1\.squarespace/i.test(html ?? '') || (text ?? '').length < 300;
}

// The best same-site link to a page that lists programming.
function findEventsLink(html, baseUrl) {
  if (!html) return null;
  const $ = load(html);
  let best = null;
  $('a[href]').each((_, el) => {
    let href;
    try { href = new URL($(el).attr('href'), baseUrl); } catch { return; }
    if (!/^https?:$/.test(href.protocol) || websiteHost(href.href) !== websiteHost(baseUrl)) return;
    const hay = `${$(el).text()} ${href.pathname.replace(/[-_/]/g, ' ')}`;
    if (!EVENTS_LINK_RE.test(hay) || /\b(past|archive|shop|cart|gift|tickets?\/\d)/i.test(hay)) return;
    const depth = href.pathname.split('/').filter(Boolean).length;
    if (!best || depth < best.depth) best = { url: `${href.origin}${href.pathname}`, depth };
  });
  return best?.url ?? null;
}

// Wix sites rarely set og:image; their photos are wixstatic media URLs with
// a resize transform (".../media/<id>~mv2.jpg/v1/fill/w_147,h_110,blur_2/...").
// Swapping the transform for a plain fit gives a full photo. The 32/180/192 px
// "lg_1" variants are the favicon, so they're skipped.
function wixContentImages(html) {
  const out = [];
  for (const m of String(html ?? '').matchAll(/https:\/\/static\.wixstatic\.com\/media\/([A-Za-z0-9_]+(?:~|%7E)mv2\.(?:jpe?g|png|webp))\/v1\/[a-z]+\/([^/"'\s]+)/gi)) {
    const transform = decodeURIComponent(m[2]);
    if (/lg_1/.test(transform)) continue;
    // A capped size instead of the original upload (phone photos run 3–8 MB).
    const file = decodeURIComponent(m[1]);
    const url = `https://static.wixstatic.com/media/${file}/v1/fit/w_1600,h_1600,q_85/${file.replace('~', '_')}`;
    if (!out.includes(url)) out.push(url);
  }
  return out.slice(0, 4);
}

function formatPhone(raw) {
  if (!raw) return null;
  const d = String(raw).replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : String(raw).trim();
}

async function safeFetch(url) {
  try {
    const r = await fetchHtml(url, { timeoutMs: 12_000 });
    return r.ok ? r : { ...r, html: '' };
  } catch (err) {
    return { ok: false, status: 0, html: '', finalUrl: url, error: err.message };
  }
}

function properCity(market, submittedCity, ctx) {
  if (submittedCity) return submittedCity; // the submitter's mailing city (Sunnyside, Astoria) is fine
  if (!ctx) return null;
  if (market === 'nyc' && /^new york( city)?$/i.test(ctx.place ?? '')) {
    return !ctx.locality || /^manhattan$/i.test(ctx.locality) ? 'New York' : ctx.locality;
  }
  return ctx.place ?? null;
}

function publicPhotoUrl(path) {
  const base = process.env.SUPABASE_URL;
  return base && path ? `${base.replace(/\/$/, '')}/storage/v1/object/public/user-photos/${path}` : null;
}

// ── geocoding ──────────────────────────────────────────────────────────────

// Tries each market; the first whose core area holds the result wins.
async function geocodeAcrossMarkets(name, address, token) {
  for (const slug of MARKET_SLUGS) {
    let g = null;
    try {
      g = await geocodeAddress(buildGeocodeQuery(name, address), token, slug);
    } catch { /* Mapbox hiccup: try the next market, then report a failure */ }
    if (g && inBbox(g.latitude, g.longitude, MARKETS[slug].coreBbox)) return { ...g, market: slug };
  }
  return null;
}

// ── duplicates ─────────────────────────────────────────────────────────────

async function findDuplicateVenues(db, { name, lat, lng, host }) {
  const out = new Map();
  if (lat != null && lng != null) {
    const dLat = DUPLICATE_RADIUS_M / 111_000;
    const dLng = DUPLICATE_RADIUS_M / (111_000 * Math.cos((lat * Math.PI) / 180));
    const { data, error } = await db.from('venues')
      .select('id, name, address, latitude, longitude, can_display, website_url, permanently_closed_at')
      .gte('latitude', lat - dLat).lte('latitude', lat + dLat)
      .gte('longitude', lng - dLng).lte('longitude', lng + dLng)
      .limit(200);
    if (error) throw new Error(`duplicate lookup failed: ${error.message}`);
    for (const v of data ?? []) {
      if (looksLikeSameVenue(name, v.name) || looksLikeSameVenue(v.name, name) || isSamePlace({ name, latitude: lat, longitude: lng }, { name: v.name, center: [v.longitude, v.latitude] })) {
        const m = Math.round(metersBetween(lat, lng, v.latitude, v.longitude));
        out.set(v.id, { venueId: v.id, name: v.name, address: v.address, reason: `same name ${m} m away`, canDisplay: !!v.can_display });
      }
    }
  }
  if (host && !SOCIAL_HOSTS.test(host)) {
    const { data, error } = await db.from('venues')
      .select('id, name, address, latitude, longitude, can_display, website_url')
      .ilike('website_url', `%${host}%`)
      .limit(20);
    if (error) throw new Error(`website duplicate lookup failed: ${error.message}`);
    for (const v of data ?? []) {
      if (websiteHost(v.website_url) !== host || out.has(v.id)) continue;
      const near = lat == null || v.latitude == null || metersBetween(lat, lng, v.latitude, v.longitude) <= SAME_DOMAIN_RADIUS_M;
      if (near) out.set(v.id, { venueId: v.id, name: v.name, address: v.address, reason: `same website (${host})`, canDisplay: !!v.can_display });
    }
  }
  return [...out.values()];
}

// ── the check ──────────────────────────────────────────────────────────────

/**
 * Runs every check for one community_submissions row and drafts the listing.
 * Reads the web and Mapbox; writes nothing.
 */
export async function checkSubmission(db, row, { token = process.env.MAPBOX_TOKEN, useLlm = !!process.env.GEMINI_API_KEY } = {}) {
  const checks = [];
  const add = (id, label, status, detail, evidence = null) => checks.push({ id, label, status, detail, evidence });
  const sources = {};
  const isPlace = row.kind === 'place';
  const name = String(row.name ?? '').trim();

  // 1. Name
  if (isPlace && isIrrelevantVenueName(name)) {
    add('name', 'Name', 'fail', 'Looks like a street, building service or other non-destination (isIrrelevantVenueName).');
  } else if (isPlace && isGenericName(name)) {
    add('name', 'Name', 'warn', 'Name only says what kind of place it is ("Books", "Gallery") — confirm the real name.');
  } else {
    add('name', 'Name', 'pass', 'Reads like a real name.');
  }

  // 2. Link
  const linkUrl = normalizeUrl(row.link);
  const host = linkUrl ? websiteHost(linkUrl.href) : null;
  const isSocial = !!host && SOCIAL_HOSTS.test(host);
  let linkPage = { ok: false, html: '' };
  let rootPage = { ok: false, html: '' };
  if (!linkUrl) {
    add('link', 'Link', 'fail', `"${row.link}" isn't a usable URL.`);
  } else if (await isBlockedWebsite(linkUrl.href, db)) {
    add('link', 'Link', 'fail', `${host} is on the blocked list (parked or hijacked domain).`);
  } else {
    linkPage = await safeFetch(linkUrl.href);
    const isRoot = linkUrl.pathname === '/' || linkUrl.pathname === '';
    rootPage = isRoot || isSocial ? linkPage : await safeFetch(siteRoot(linkUrl));
    if (isSocial) {
      add('link', 'Link', linkPage.ok ? 'pass' : 'warn',
        linkPage.ok ? `Social/listing link on ${host} — fine as evidence, not used as the website.` : `${host} didn't answer a plain fetch (normal for social sites).`,
        linkUrl.href);
    } else {
      const site = await checkVenueWebsite({ name, website_url: siteRoot(linkUrl) });
      const hard = site.signals.find(s => ['website_dead', 'domain_parked', 'domain_hijacked'].includes(s.signal));
      const soft = site.signals.find(s => ['closed_text', 'website_mismatch'].includes(s.signal));
      if (hard) add('link', 'Link', 'fail', `${hard.signal.replace(/_/g, ' ')}: ${hard.detail}`, linkUrl.href);
      else if (soft) add('link', 'Link', 'warn', `${soft.signal.replace(/_/g, ' ')}: ${soft.detail}`, linkUrl.href);
      else if (!linkPage.ok && !rootPage.ok) add('link', 'Link', 'warn', `Site didn't answer (HTTP ${linkPage.status || 'error'}); may block bots.`, linkUrl.href);
      else add('link', 'Link', 'pass', `${host} is up${isRoot ? '' : ` (submitted a sub-page: ${linkUrl.pathname})`}.`, linkUrl.href);
    }
  }

  const linkText = pageText(linkPage.html);
  const rootText = rootPage === linkPage ? linkText : pageText(rootPage.html);
  const siteText = `${rootText} ${linkText}`.trim();
  const siteTitle = pageTitle(rootPage.html) || pageTitle(linkPage.html);

  // 3. Does the page talk about this place/event?
  if (siteText || siteTitle) {
    const relevant = looksRelevant(name, `${siteTitle} ${siteText.slice(0, 8000)}`);
    add('mentions', 'Page mentions it', relevant ? 'pass' : 'warn',
      relevant ? `"${siteTitle || host}" mentions ${name}.` : `Couldn't find "${name}" on the linked page.`);
  } else if (linkUrl) {
    add('mentions', 'Page mentions it', 'warn', 'Page had no readable text (JavaScript-only or blocked).');
  }

  // 4. Location
  const submitted = splitUSAddress(row.address);
  const geo = token ? await geocodeAcrossMarkets(isPlace ? name : null, row.address, token) : null;
  if (!token) add('geocode', 'Address', 'warn', 'MAPBOX_TOKEN not set — address not checked.');
  else if (!geo) add('geocode', 'Address', 'fail', `"${row.address}" didn't geocode inside NYC or Metro Detroit.`);
  else add('geocode', 'Address', 'pass', `Geocodes in ${MARKETS[geo.market].displayName}${geo.neighborhood ? ` (${geo.neighborhood})` : ''}.`,
    `${geo.latitude.toFixed(5)}, ${geo.longitude.toFixed(5)}`);

  const ctx = geo && token ? await reverseGeocodeContext(geo.longitude, geo.latitude, token).catch(() => null) : null;

  // 5. Mapbox knows a business by that name at that spot
  let poi = null;
  if (geo && isPlace && token) {
    const q = [name, submitted.line ?? ctx?.addressLine].filter(Boolean).join(' ');
    const candidates = await searchPoiByName(q, geo.market, token).catch(() => []);
    poi = candidates.find(c => isSamePlace({ name, latitude: geo.latitude, longitude: geo.longitude }, c)) ?? null;
    add('poi', 'Real business there', poi ? 'pass' : 'warn',
      poi ? `Mapbox lists "${poi.name}" at ${poi.addressLine ?? 'this spot'}${poi.poiCategoryIds?.length ? ` (${poi.poiCategoryIds.join(', ')})` : ''}.`
          : 'No business by this name within 150 m in Mapbox — common for new or small spots.');
  }

  // 6. The site's own address agrees
  const wantKey = addressKey(row.address);
  // Many sites print the address without a ZIP (often only in the <title>),
  // which findAddressInText needs, so also look for "4518 skillman" itself.
  const normalizedSite = ` ${siteTitle} ${siteText} `.toLowerCase().replace(/(\d+)-(\d+)/g, '$1$2').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ');
  const siteAddress = findAddressInText(`${siteTitle} ${siteText}`);
  const siteKey = addressKey(siteAddress) ?? (wantKey && normalizedSite.includes(` ${wantKey} `) ? wantKey : null);
  const poiKey = addressKey(poi?.addressLine);
  if (siteKey && wantKey) {
    add('site_address', 'Address on their site', siteKey === wantKey ? 'pass' : 'warn',
      siteKey === wantKey ? `Site lists the same address${siteAddress ? ` (${siteAddress})` : ''}.` : `Site lists ${siteAddress}, not ${row.address}.`, siteAddress);
  } else if (poiKey && wantKey) {
    add('site_address', 'Address matches Mapbox', poiKey === wantKey ? 'pass' : 'warn',
      poiKey === wantKey ? `No address on the site; Mapbox has the same (${poi.addressLine}).` : `No address on the site; Mapbox has ${poi.addressLine}.`);
  } else if (isPlace) {
    add('site_address', 'Address on their site', 'warn', 'No street address found on the site to compare.');
  }

  // 7. Already on the map?
  const websiteUrl = linkUrl && !isSocial ? siteRoot(linkUrl) : (poi?.website ?? null);
  const duplicates = isPlace
    ? await findDuplicateVenues(db, { name, lat: geo?.latitude, lng: geo?.longitude, host: websiteHost(websiteUrl) })
    : [];
  if (isPlace) {
    add('duplicate', 'Not already on the map', duplicates.length ? 'warn' : 'pass',
      duplicates.length ? `Possible match: ${duplicates.map(d => `${d.name} (#${d.venueId}, ${d.reason})`).join('; ')}.` : 'No matching venue nearby or with the same website.');
  }

  // 8. Event-only checks
  let eventVenue = null;
  if (!isPlace) {
    const start = row.start_time ? new Date(row.start_time) : null;
    add('start', 'Date', start && start > new Date() ? 'pass' : 'fail',
      start ? (start > new Date() ? `Starts ${start.toISOString()}.` : 'Already happened.') : 'No start time.');
    if (linkUrl) {
      const { data: same } = await db.from('events').select('id, title').eq('source_url', linkUrl.href).limit(1);
      if (same?.length) add('event_duplicate', 'Not already listed', 'warn', `Already listed as event #${same[0].id} "${same[0].title}".`);
      else add('event_duplicate', 'Not already listed', 'pass', 'No event with this link yet.');
    }
    if (geo) {
      const near = await findDuplicateVenues(db, { name: '', lat: geo.latitude, lng: geo.longitude, host: null }).catch(() => []);
      eventVenue = near[0] ?? null;
    }
  }

  // ── enrichment ───────────────────────────────────────────────────────────
  const siteInfo = websiteUrl ? await enrichVenue(websiteUrl, name) : { description: null, image_url: null, phone: null, opening_hours: null };

  const images = [];
  if (row.image_storage_path) {
    const url = publicPhotoUrl(row.image_storage_path);
    if (url) images.push({ source: 'submitter_photo', url, storagePath: row.image_storage_path });
  }
  if (siteInfo.image_url) images.push({ source: 'website', url: siteInfo.image_url });
  if (!siteInfo.image_url && linkPage.html) {
    const og = load(linkPage.html)('meta[property="og:image"]').attr('content');
    const ok = og ? await validateImageUrl(og) : null;
    if (ok) images.push({ source: 'website', url: ok });
  }
  if (!images.some(i => i.source === 'website')) {
    for (const url of wixContentImages(`${rootPage.html ?? ''} ${linkPage.html ?? ''}`)) {
      const ok = await validateImageUrl(url);
      if (ok) images.push({ source: 'website', url: ok });
    }
  }
  const logoKey = process.env.LOGO_DEV_PUBLISHABLE_KEY;
  if (!images.length && logoKey && websiteUrl) {
    images.push({ source: 'logo', url: `https://img.logo.dev/${websiteHost(websiteUrl)}?token=${logoKey}&fallback=404` });
  }
  const realPhotos = images.filter(i => i.source !== 'logo').length;
  add('image', 'Photo', realPhotos ? 'pass' : 'warn',
    realPhotos ? `${images.length} candidate${images.length > 1 ? 's' : ''} (${[...new Set(images.map(i => i.source))].join(', ')}).`
      : images.length ? 'Only a logo — ask the submitter for a photo.' : 'No photo from the submitter or the site — ask them to add one.');

  const userDescription = row.description?.trim() || null;
  const description = userDescription ?? siteInfo.description ?? null;
  sources.description = userDescription ? 'submitter' : siteInfo.description ? 'website' : 'none';

  const phone = formatPhone(poi?.phone ?? siteInfo.phone);
  sources.phone = poi?.phone ? 'mapbox' : siteInfo.phone ? 'website' : 'none';
  const openingHours = siteInfo.opening_hours ?? (poi?.openHours ? mapboxHoursToOsm(poi.openHours) : null);
  sources.openingHours = siteInfo.opening_hours ? 'website' : openingHours ? 'mapbox' : 'none';

  // Categories: the submitter's chips, then keyword rules over everything we
  // know, then the venue-kind rules; the LLM only when nothing matched.
  const hints = (row.category_hints ?? []).filter(c => CATEGORIES.includes(c));
  const evidence = [userDescription, siteInfo.description, siteTitle, rootText.slice(0, 1500)].filter(Boolean).join(' ');
  let { categories, subCategories } = classify({
    title: isPlace ? null : name,
    venue_name: isPlace ? name : null,
    description: evidence,
    categoryHints: hints,
  });
  sources.categories = hints.length ? 'submitter + rules' : 'rules';
  if (isPlace) {
    const kind = venueKindCorrection({ name, categories, sub_categories: subCategories, poi_categories: poi?.poiCategoryIds ?? [], exhibition_series_count: 0 });
    if (kind) { categories = kind.categories; subCategories = kind.sub_categories; sources.categories += ` + ${kind.rule}`; }
  }
  if (!categories.length && useLlm && evidence) {
    try {
      const { classifyVenueWithLLM } = await import('./llm-categorize.js');
      const llm = await classifyVenueWithLLM({ name, evidenceText: evidence.slice(0, 4000) });
      if (llm.categories.length) { categories = llm.categories; subCategories = llm.sub_categories; sources.categories = 'llm'; }
    } catch { /* no key or quota: the admin picks */ }
  }
  // Keep at most three, submitter's picks first.
  categories = [...new Set([...hints, ...categories])].slice(0, 3);
  add('categories', 'Category', categories.length ? 'pass' : 'warn',
    categories.length ? `${categories.join(', ')} (${sources.categories}).` : 'No category found — pick one or it won’t show on the map.');

  const isHostOnly = isPlace ? poiSaysHostOnly(poi?.poiCategoryIds ?? [], categories, false) : false;

  // An events/booking page we could scrape later.
  let eventSourceUrl = null;
  if (isPlace && linkUrl && !isSocial) {
    const isRoot = linkUrl.pathname === '/' || linkUrl.pathname === '';
    eventSourceUrl = !isRoot && EVENTS_LINK_RE.test(linkUrl.pathname.replace(/[-_/]/g, ' '))
      ? `${linkUrl.origin}${linkUrl.pathname}`
      : findEventsLink(rootPage.html, siteRoot(linkUrl));
  }
  // Wix/Squarespace booking pages are JavaScript-rendered: they need a
  // headless scrape (a per-site cost decision when the source is promoted).
  const eventSourceRender = !!eventSourceUrl && isWixOrJsShell(rootPage.html || linkPage.html, linkText || rootText);

  const addressLine = submitted.line ?? poi?.addressLine ?? ctx?.addressLine ?? null;
  const city = properCity(geo?.market, submitted.city, ctx);
  const region = submitted.region ?? ctx?.regionCode ?? poi?.regionCode ?? null;
  const postalCode = submitted.postal ?? ctx?.postcode ?? poi?.postcode ?? null;
  sources.address = submitted.line ? 'submitter' : poi?.addressLine ? 'mapbox' : 'geocode';
  sources.location = geo ? 'mapbox geocode' : 'none';
  sources.websiteUrl = linkUrl && !isSocial ? 'submitter link (root)' : poi?.website ? 'mapbox' : 'none';

  const proposed = {
    name,
    venueName: isPlace ? name : (eventVenue?.name ?? findSiteNameFromTitle(rootPage.html ?? '') ?? addressLine),
    venueId: isPlace ? null : (eventVenue?.venueId ?? null),
    address: [addressLine, city, [region, postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ') || row.address,
    addressLine,
    city,
    region,
    postalCode,
    lat: geo?.latitude ?? null,
    lng: geo?.longitude ?? null,
    neighborhood: geo?.neighborhood ?? ctx?.neighborhood ?? null,
    market: geo?.market ?? null,
    websiteUrl,
    phone,
    openingHours,
    description,
    categories,
    subCategories,
    isHostOnly,
    images,
    eventSourceUrl,
    eventSourceRender,
    sources,
  };

  // ── verdict ─────────────────────────────────────────────────────────────
  const byId = Object.fromEntries(checks.map(c => [c.id, c]));
  const anyFail = checks.some(c => c.status === 'fail');
  const anyWarn = checks.some(c => c.status === 'warn' && c.id !== 'image');
  const corroborated = byId.poi?.status === 'pass' || byId.site_address?.status === 'pass';
  let verdict;
  if (anyFail) verdict = 'suggest_reject';
  else if (byId.link?.status === 'pass' && byId.mentions?.status === 'pass' && corroborated && !duplicates.length) verdict = 'verified';
  else if (!anyWarn) verdict = 'likely';
  else verdict = corroborated && !duplicates.length ? 'likely' : 'needs_look';

  return { verdict, checks, proposed, duplicates, version: REVIEW_DATA_VERSION };
}

// ── batch + follow-up ──────────────────────────────────────────────────────

/**
 * Checks pending submissions that haven't been checked yet (or `ids`, or
 * every pending row with `recheck`). Writes review_data unless dryRun.
 */
export async function runSubmissionChecks(db, { ids = null, recheck = false, dryRun = false, limit = 25, log = () => {} } = {}) {
  let q = db.from('community_submissions').select('*').order('created_at', { ascending: true }).limit(limit);
  if (ids?.length) q = q.in('id', ids);
  else {
    q = q.eq('status', 'pending');
    if (!recheck) q = q.is('checked_at', null);
  }
  const { data: rows, error } = await q;
  if (error) {
    if (/checked_at|review_data/.test(error.message)) throw new Error('Apply supabase/migrations/20261227000000_community_submission_review.sql first.');
    throw new Error(`submission lookup failed: ${error.message}`);
  }

  const results = [];
  for (const row of rows ?? []) {
    try {
      const review = await checkSubmission(db, row);
      results.push({ id: row.id, name: row.name, review });
      log(`#${row.id} ${row.name}: ${review.verdict}`);
      if (!dryRun) {
        const { error: upErr } = await db.from('community_submissions')
          .update({ review_data: review, checked_at: new Date().toISOString() })
          .eq('id', row.id);
        if (upErr) throw new Error(upErr.message);
      }
    } catch (err) {
      results.push({ id: row.id, name: row.name, error: err.message });
      log(`#${row.id} ${row.name}: check failed — ${err.message}`);
    }
  }
  return { checked: results.filter(r => !r.error).length, failed: results.filter(r => r.error).length, results };
}

/**
 * After approval: registers the venue's events/booking page as a candidate
 * event source (a person promotes it via supabase/reviews/event_sources_review.sql),
 * then stamps followed_up_at. Venue website enrichment, POI typing, dedupe
 * and display gating already happen in the runner's other stages.
 */
export async function followUpApprovedSubmissions(db, { log = () => {} } = {}) {
  const { data: rows, error } = await db.from('community_submissions')
    .select('id, name, kind, venue_id, review_data')
    .eq('status', 'promoted')
    .is('followed_up_at', null)
    .limit(50);
  if (error) throw new Error(`follow-up lookup failed: ${error.message}`);

  let sourcesAdded = 0;
  for (const row of rows ?? []) {
    const p = row.review_data?.proposed;
    if (row.kind === 'place' && row.venue_id && p?.eventSourceUrl) {
      try {
        const existing = await getSourceByUrl(db, p.eventSourceUrl);
        if (!existing) {
          await insertSource(db, {
            url: p.eventSourceUrl,
            venueId: row.venue_id,
            market: p.market ?? 'nyc',
            status: 'candidate',
            renderMode: p.eventSourceRender ? 'headless' : null,
            fallbackCategoryHints: p.categories?.length ? p.categories : null,
          });
          sourcesAdded++;
          log(`#${row.id} ${row.name}: candidate source ${p.eventSourceUrl}${p.eventSourceRender ? ' (headless)' : ''}`);
        }
      } catch (err) {
        log(`#${row.id} ${row.name}: could not add source — ${err.message}`);
      }
    }
    const { error: upErr } = await db.from('community_submissions').update({ followed_up_at: new Date().toISOString() }).eq('id', row.id);
    if (upErr) log(`#${row.id}: could not stamp followed_up_at — ${upErr.message}`);
  }
  return { followedUp: rows?.length ?? 0, sourcesAdded };
}
