// Headless-rendering decision. Playwright is deliberately NOT added as a
// dependency yet (see plan) — neither of the two example target sites this
// pipeline was designed against turned out to need it (Luma has a plain-
// HTTP shadow API; bibliothequenyc.com doesn't appear to publish events on
// its own site at all), so adding the single most expensive resource in
// this design before a real site proves it necessary would be exactly the
// kind of "escalate just in case" this pipeline is built to avoid.
//
// Museum sources later proved a render necessary, so renderHeadless() below
// now renders through Apify (scrapers/lib/fetchViaApify.js) — still no
// local Playwright dependency. Two ways in: a source stored with
// render_mode='headless' (bot-walled sites, rendered up front), or
// needsHeadlessRender() spotting an empty SPA shell mid-pipeline.

import { fetchRenderedHtml } from '../lib/fetchViaApify.js';

const EMPTY_ROOT_RE = /<div[^>]+id=["'](root|app|__next)["']/i;
const SPA_BUNDLE_RE = /_next\/static|\/static\/js\/main\.[a-z0-9]+\.js|vite\/client|assets\/index-[a-z0-9]+\.js/i;

function bodyTextLength(html) {
  const match = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  if (!match) return 0;
  return match[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().length;
}

// Escalate only when the plain-fetch result shows a concrete empty-shell
// signature AND detection couldn't reach a confident yes/no on its own —
// never on a flat "no" (nothing to render), never on a confident "yes"
// (already have what's needed).
export function needsHeadlessRender(html, detection) {
  if (!detection || detection.verdict !== 'maybe') return { needed: false, reasonCode: null };

  const textLen = bodyTextLength(html);
  const hasEmptyRoot = EMPTY_ROOT_RE.test(html) && textLen < 200;
  const hasSparseBundlePage = SPA_BUNDLE_RE.test(html) && textLen < 500;

  if (hasEmptyRoot || hasSparseBundlePage) {
    return { needed: true, reasonCode: null };
  }
  return { needed: false, reasonCode: null };
}

// Headless rendering, now real: museum sources proved it necessary (MoMA,
// the Met, Frick, Brooklyn Museum, Gagosian, and DIA /exhibitions all
// answer plain HTTP with a 403/418/429 bot wall; the Guggenheim's
// exhibitions page is an empty JS shell). Delegates to the same Apify
// renderer dia.js/umma.js already use (scrapers/lib/fetchViaApify.js) — no
// local headless-browser dependency added. Paid per call, so sources that
// need it are stored with render_mode='headless' and min_recheck_hours
// (see genericurl/index.js) rather than rendering on every run.
//
// Without APIFY_TOKEN this still fails loudly-but-softly with
// 'render_unsupported' (a soft reason code — never counts toward a source
// going 'broken').
export async function renderHeadless(url) {
  if (!process.env.APIFY_TOKEN) {
    const err = new Error('Headless rendering needs APIFY_TOKEN (scrapers/lib/fetchViaApify.js)');
    err.reasonCode = 'render_unsupported';
    throw err;
  }
  const html = await fetchRenderedHtml(url);
  if (!html) {
    const err = new Error(`Apify render returned no HTML for ${url}`);
    err.reasonCode = 'render_failed';
    throw err;
  }
  return html;
}
