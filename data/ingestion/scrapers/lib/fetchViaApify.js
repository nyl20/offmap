// Shared renderer for one-off sources blocked by bot-protection (Cloudflare
// managed challenges, etc.) that plain fetch can never reach — confirmed
// live against dia.org and umma.umich.edu (`cf-mitigated: challenge` on
// every plain HTTP request, even with a real browser User-Agent; the whole
// umich.edu domain, including its own central Localist calendar, sits
// behind the same wall). This is the exact wall that already left
// moma.js/met.js/brooklynmuseum.js as blocked stubs.
//
// Reuses the apify-client dependency already integrated for Instagram
// scraping (scrapers/instagram/fetchApify.js) rather than adding a local
// headless-browser dependency — this project has deliberately avoided that
// so far (see genericurl/renderDecision.js) pending a real source proving
// it necessary; dia.js/umma.js are that proof.
//
// Verified live during implementation: apify/website-content-crawler's
// `playwright:adaptive` crawler type gets past both sites' challenge.
// `htmlTransformer: 'none'` is required to get the real server-rendered
// markup (with its actual CSS classes) rather than the actor's default
// Readability-cleaned text, which strips every class/attribute and breaks
// cheerio selectors. `saveHtmlAsFile: true` must also be set explicitly —
// without it the dataset item carries neither inline `html` nor an
// `htmlUrl` at all (observed live: a run reports success with 0 errors,
// but the item has nothing to read). With it set, the HTML is written to
// Apify's key-value store and this does one extra plain fetch of that
// signed `htmlUrl` (Apify's own CDN — never the target site, never
// blocked) to read it.

import { ApifyClient } from 'apify-client';

const ACTOR_ID = 'apify/website-content-crawler';

/**
 * Fetches one URL's fully rendered HTML through Apify. Returns null (never
 * throws) on any failure — callers should treat that the same as an HTTP
 * block from any other scraper: log a warning, return [].
 */
export async function fetchRenderedHtml(url) {
  if (!process.env.APIFY_TOKEN) return null;
  const client = new ApifyClient({ token: process.env.APIFY_TOKEN });

  let run;
  try {
    run = await client.actor(ACTOR_ID).call({
      startUrls: [{ url }],
      crawlerType: 'playwright:adaptive',
      maxCrawlDepth: 0,
      maxCrawlPages: 1,
      htmlTransformer: 'none',
      saveHtmlAsFile: true,
      saveMarkdown: false,
    });
  } catch (err) {
    console.warn(`[fetchViaApify] actor run failed for ${url}: ${err.message}`);
    return null;
  }

  if (run.status !== 'SUCCEEDED') {
    console.warn(`[fetchViaApify] actor run did not succeed for ${url} (status: ${run.status})`);
    return null;
  }

  let items;
  try {
    ({ items } = await client.dataset(run.defaultDatasetId).listItems());
  } catch (err) {
    console.warn(`[fetchViaApify] reading dataset failed for ${url}: ${err.message}`);
    return null;
  }

  const item = items[0];
  if (item?.html) return item.html;

  if (item?.htmlUrl) {
    try {
      const res = await fetch(item.htmlUrl);
      if (res.ok) return await res.text();
    } catch (err) {
      console.warn(`[fetchViaApify] fetching htmlUrl failed for ${url}: ${err.message}`);
    }
  }

  console.warn(`[fetchViaApify] no html returned for ${url}`);
  return null;
}
