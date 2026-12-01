const PAGE_SIZE = 1000;
const LOGO_CDN_BASE = 'https://img.logo.dev';
const USER_AGENT = 'offmap-bot/1.0 (NYC events discovery app; venue image backfill)';

// A live run at CONCURRENCY=8 with no delay hit HTTP 429 on ~80% of ~580
// requests almost immediately, and — worse — a handful of well-spaced
// single requests made minutes later still came back as CloudFront edge
// errors rather than Logo.dev's own 404/200, suggesting that burst pushed
// this key into something stricter than ordinary per-request throttling
// (a short account/IP-level cooldown), not just ordinary rate limiting.
// Serial with a real delay between requests, plus backing off and retrying
// on an explicit 429 rather than giving up immediately, is far more
// conservative than the Wikidata script's pacing needed to be against a
// public good-citizen SPARQL endpoint — Logo.dev is a commercial CDN
// designed for volume, but evidently not at this one key's current limit.
const REQUEST_DELAY_MS = 500;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RETRIES_ON_429 = 2;
const RETRY_BACKOFF_MS = 3000;

// Logo.dev's own lookup, by design, isn't a company-website domain —
// skipping it (and other link-in-bio / no-code-builder hosts whose bare
// domain belongs to the platform, not the venue) avoids writing that
// platform's own logo in as if it were the venue's.
const NON_OWNED_DOMAIN_HOSTS = [
  'instagram.com', 'facebook.com', 'twitter.com', 'x.com', 'tiktok.com',
  'linktr.ee', 'linktree.com', 'beacons.ai', 'bio.link', 'msha.ke', 'withkoji.com',
  'squarespace.com', 'square.site', 'wixsite.com', 'wix.com', 'weebly.com',
  'godaddysites.com', 'carrd.co', 'bit.ly',
];

function extractDomain(websiteUrl) {
  try {
    const { hostname } = new URL(websiteUrl);
    return hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return null;
  }
}

function isNonOwnedDomain(hostname) {
  return NON_OWNED_DOMAIN_HOSTS.some((h) => hostname === h || hostname.endsWith(`.${h}`));
}

async function fetchCandidateVenues(db) {
  const rows = [];
  let from = 0;
  while (true) {
    const { data, error } = await db
      .from('venues')
      .select('id, name, website_url')
      .is('image_url', null)
      .not('website_url', 'is', null)
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`venues lookup failed: ${error.message}`);
    rows.push(...data);
    if (data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return rows;
}

// fallback=404 is required: without it, an unrecognized domain still comes
// back HTTP 200 with a generated monogram placeholder, which would
// otherwise get written in as if it were a real logo (see Logo.dev's own
// troubleshooting docs). A real 200 here means Logo.dev found an actual
// brand asset for this domain.
//
// Deliberately NOT run through scrapers/utils.js's validateImageUrl() —
// isIrrelevantImageUrl() rejects any URL containing the substring "logo"
// specifically to catch a nav/chrome logo picked up *by accident* while
// scraping a page for its subject photo. Here the logo is the deliberately
// requested result, not an accident, and that filter would reject
// img.logo.dev's own URL on sight. Logo.dev's 200-vs-404 status is already
// the correctness signal for this path.
async function lookupLogoOnce(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { headers: { 'User-Agent': USER_AGENT }, redirect: 'follow', signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function lookupLogo(domain, publishableKey) {
  const url = `${LOGO_CDN_BASE}/${domain}?token=${publishableKey}&fallback=404`;

  for (let attempt = 0; attempt <= MAX_RETRIES_ON_429; attempt++) {
    const res = await lookupLogoOnce(url);
    if (res.status === 404) return null;
    if (res.ok) return url;
    if (res.status === 429 && attempt < MAX_RETRIES_ON_429) {
      await new Promise((r) => setTimeout(r, RETRY_BACKOFF_MS * (attempt + 1)));
      continue;
    }
    throw new Error(`Logo.dev request failed: HTTP ${res.status}`);
  }
  return null;
}

/**
 * Finds a Logo.dev brand-logo image for each candidate venue (image_url
 * null, website_url present) and returns the proposed matches without
 * writing anything — mirrors findWikidataImageMatches's
 * find-then-apply split and dry-run-first convention.
 *
 * Requires a free Logo.dev publishable key (LOGO_DEV_PUBLISHABLE_KEY) — the
 * *publishable* key, not the secret API key; Logo.dev's own docs describe
 * the publishable key as meant to be embedded in a client-facing image URL
 * like this one, same concept as a Stripe publishable key.
 */
export async function findLogoImageMatches(db, { publishableKey = process.env.LOGO_DEV_PUBLISHABLE_KEY } = {}) {
  if (!publishableKey) throw new Error('LOGO_DEV_PUBLISHABLE_KEY is not set');

  const candidates = await fetchCandidateVenues(db);
  const matches = [];
  const skippedNonOwned = [];

  for (const venue of candidates) {
    const domain = extractDomain(venue.website_url);
    if (!domain) continue;
    if (isNonOwnedDomain(domain)) {
      skippedNonOwned.push(venue);
      continue;
    }
    try {
      const imageUrl = await lookupLogo(domain, publishableKey);
      if (imageUrl) matches.push({ venueId: venue.id, venueName: venue.name, domain, imageUrl });
    } catch (err) {
      console.warn(`[logo-backfill] venue ${venue.id} "${venue.name}" (${domain}) lookup failed: ${err.message}`);
    }
    await new Promise((r) => setTimeout(r, REQUEST_DELAY_MS));
  }

  if (skippedNonOwned.length) {
    console.log(`[logo-backfill] skipped ${skippedNonOwned.length} venue(s) whose website_url is a social/link-in-bio/site-builder host, not an owned domain.`);
  }

  return matches;
}

/**
 * Writes each match's image_url directly, guarded by `image_url IS NULL`
 * against a real image having been written by something else between
 * findLogoImageMatches() and this call — same reasoning as
 * applyWikidataImageMatches in backfill-wikidata-images.js.
 */
export async function applyLogoImageMatches(db, matches) {
  const results = { applied: 0, failed: [] };
  for (const match of matches) {
    const { error } = await db
      .from('venues')
      .update({ image_url: match.imageUrl })
      .eq('id', match.venueId)
      .is('image_url', null);
    if (error) results.failed.push({ id: match.venueId, message: error.message });
    else results.applied++;
  }
  return results;
}
