import fetch from 'node-fetch';
import { load } from 'cheerio';
import { looksRelevant } from './enrichVenue.js';

const USER_AGENT = 'offmap-bot/1.0 (NYC events discovery app)';
const TIMEOUT_MS = 8000;
const MAX_CHARS  = 4000;

const clean = s => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * Pulls the parts of a venue's homepage that say what kind of place it is,
 * for db/reclassify-venues.js. Navigation link text is the most telling
 * signal — "Shop / Footwear / Outerwear" vs "Exhibitions / Visit" vs
 * "Classes / Workshops" — which enrichVenue()'s meta-description-only scrape
 * never captured.
 *
 * Same relevance guard as enrichVenue(): a parked/hijacked domain whose
 * title+description never mention the venue is discarded entirely.
 *
 * @returns {Promise<{status: 'ok'|'irrelevant'|'error', text: string|null}>}
 */
export async function fetchVenueWebsiteEvidence(websiteUrl, venueName) {
  let html;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const res = await fetch(websiteUrl, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' },
      signal: controller.signal,
      redirect: 'follow',
    });
    clearTimeout(timer);
    if (!res.ok || !/html/i.test(res.headers.get('content-type') ?? 'text/html')) return { status: 'error', text: null };
    html = await res.text();
  } catch {
    return { status: 'error', text: null };
  }

  const $ = load(html);
  let ldDescription = null;
  $('script[type="application/ld+json"]').each((_, el) => {
    if (ldDescription) return;
    try {
      const data = JSON.parse($(el).html());
      const nodes = Array.isArray(data['@graph']) ? data['@graph'] : (Array.isArray(data) ? data : [data]);
      ldDescription = nodes.map(n => n?.description).find(Boolean) ?? null;
    } catch { /* malformed JSON-LD is common */ }
  });

  const title = clean($('title').first().text());
  const description = clean(ldDescription
    ?? $('meta[property="og:description"]').attr('content')
    ?? $('meta[name="description"]').attr('content'));

  if ((title || description) && !looksRelevant(venueName, `${title} ${description}`)) {
    return { status: 'irrelevant', text: null };
  }

  const uniq = arr => [...new Set(arr.map(clean).filter(t => t && t.length <= 40))];
  const nav = uniq($('nav a, header a, [role="navigation"] a').map((_, a) => $(a).text()).get()).slice(0, 40);
  const headings = uniq($('h1, h2').map((_, h) => $(h).text()).get()).slice(0, 15);

  $('script, style, noscript, svg, nav, header, footer').remove();
  const body = clean($('main').text() || $('body').text()).slice(0, 1500);

  const text = [
    title && `Page title: ${title}`,
    description && `Site description: ${description}`,
    nav.length && `Navigation links: ${nav.join(' | ')}`,
    headings.length && `Headings: ${headings.join(' | ')}`,
    body && `Page text: ${body}`,
  ].filter(Boolean).join('\n').slice(0, MAX_CHARS);

  return { status: 'ok', text: text || null };
}
