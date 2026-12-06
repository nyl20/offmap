// Page text for the LLM tiers that KEEPS each listing's link and image,
// inline, as `[link: URL]` / `[img: URL]` markers.
//
// The plain-text helper (trimText.js stripToVisibleText) throws away every
// <a href> and <img>, so an LLM reading it can't say which detail page or
// photo belongs to which listing. Every row then fell back to the listing
// page's own URL as source_url, and insert_event's ON CONFLICT (source_url)
// DO NOTHING kept only the first row per page — a 12-show exhibitions page
// produced one event. With markers inline, the model can return each item's
// own detail URL and image, matching what the hand-written cheerio scrapers
// (dia.js, umma.js, icp.js) get from the markup directly.
//
// `urls` and `images` are returned alongside the text so callers can reject
// any URL the model returns that wasn't actually on the page.

import { load } from 'cheerio';
import { countDateLikeSubstrings } from './trimText.js';

const BLOCK_LEVEL_SELECTOR = 'p, div, li, h1, h2, h3, h4, h5, h6, tr, td, br, section, article, ul, ol, figure, figcaption, time';
const SKIP_IMG_RE = /(logo|icon|sprite|favicon|avatar|placeholder|spinner|pixel|tracking|badge)/i;

function absolutize(href, baseUrl) {
  if (!href) return null;
  const h = href.trim();
  if (!h || h.startsWith('#') || /^(mailto|tel|javascript|data):/i.test(h)) return null;
  try {
    const u = new URL(h, baseUrl);
    if (!/^https?:$/.test(u.protocol)) return null;
    u.hash = '';
    return u.toString();
  } catch {
    return null;
  }
}

function bestImageSrc($img) {
  const srcset = $img.attr('srcset') || $img.attr('data-srcset');
  if (srcset) {
    // Largest candidate in a srcset ("a.jpg 300w, b.jpg 1024w").
    const candidates = srcset.split(',').map(s => s.trim().split(/\s+/)).filter(p => p[0]);
    candidates.sort((a, b) => (parseInt(b[1]) || 0) - (parseInt(a[1]) || 0));
    if (candidates[0]?.[0]) return candidates[0][0];
  }
  return $img.attr('data-src') || $img.attr('data-lazy-src') || $img.attr('src') || null;
}

/**
 * @returns {{ text: string, urls: Set<string>, images: Set<string> }}
 */
export function annotatePage(html, baseUrl) {
  const $ = load(html);
  $('script, style, noscript, svg, nav, footer, header, iframe, button, select, input, textarea').remove();

  const urls = new Set();
  const images = new Set();
  const pageUrl = absolutize(baseUrl, baseUrl);

  $('img').each((_, el) => {
    const $img = $(el);
    const src = absolutize(bestImageSrc($img), baseUrl);
    if (!src || SKIP_IMG_RE.test(src) || /\.svg(\?|$)/i.test(src)) { $img.remove(); return; }
    images.add(src);
    $img.replaceWith(` [img: ${src}] `);
  });
  // <picture><source> without a usable <img> fallback.
  $('picture source').remove();

  $('a[href]').each((_, el) => {
    const $a = $(el);
    const href = absolutize($a.attr('href'), baseUrl);
    if (!href || href === pageUrl) return;
    urls.add(href);
    $a.append(` [link: ${href}] `);
  });

  $(BLOCK_LEVEL_SELECTOR).append(' \n');
  const text = $('body').text()
    .replace(/[ \t\f\v ]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{2,}/g, '\n')
    // A card often links the same URL twice (image + title) — keep one.
    .replace(/(\[link: [^\]]+\])(\s*\1)+/g, '$1')
    .trim();

  return { text, urls, images };
}

/**
 * Annotated text trimmed to `maxChars`. Pages under the limit are returned
 * whole; longer pages keep the region densest in date-like text (where a
 * listing lives), extending outward from it, rather than the page head.
 */
export function trimAnnotatedText(html, baseUrl, { maxChars = 20_000 } = {}) {
  const page = annotatePage(html, baseUrl);
  if (page.text.length <= maxChars) return page;

  const lines = page.text.split('\n');
  // Score fixed-size windows of lines by date density, keep the best one.
  let best = { start: 0, score: -1 };
  let acc = 0, start = 0, score = 0;
  const lineScores = lines.map(l => countDateLikeSubstrings(l));
  for (let end = 0; end < lines.length; end++) {
    acc += lines[end].length + 1;
    score += lineScores[end];
    while (acc > maxChars && start < end) {
      acc -= lines[start].length + 1;
      score -= lineScores[start];
      start++;
    }
    if (score > best.score) best = { start, score };
  }
  let out = '';
  for (let i = best.start; i < lines.length && out.length + lines[i].length + 1 <= maxChars; i++) {
    out += lines[i] + '\n';
  }
  return { ...page, text: out.trim() };
}
