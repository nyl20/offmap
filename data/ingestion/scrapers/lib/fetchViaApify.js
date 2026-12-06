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

// The actor defaults to an 8 GB run, and the account's memory cap is 16 GB
// across all concurrent runs — so a third parallel render was refused
// outright ("By launching this job you will exceed the memory limit…"),
// seen live when museum sources were dry-run 4 at a time. One page with
// maxCrawlPages=1 needs far less: 4 GB per run, at most 3 at once (12 GB),
// leaves headroom for the account's other actors (Instagram). Apify bills
// memory × time, so the smaller run is also cheaper.
const RUN_MEMORY_MB = 4096;
const MAX_CONCURRENT_RUNS = 3;

let active = 0;
const waiting = [];
async function acquireSlot() {
  if (active < MAX_CONCURRENT_RUNS) { active++; return; }
  await new Promise(resolve => waiting.push(resolve));
  active++;
}
function releaseSlot() {
  active--;
  waiting.shift()?.();
}

/**
 * Fetches one URL's fully rendered HTML through Apify. Returns null (never
 * throws) on any failure — callers should treat that the same as an HTTP
 * block from any other scraper: log a warning, return [].
 */
export async function fetchRenderedHtml(url) {
  if (!process.env.APIFY_TOKEN) return null;
  const client = new ApifyClient({ token: process.env.APIFY_TOKEN });

  let run;
  await acquireSlot();
  try {
    run = await client.actor(ACTOR_ID).call({
      startUrls: [{ url }],
      crawlerType: 'playwright:adaptive',
      maxCrawlDepth: 0,
      maxCrawlPages: 1,
      htmlTransformer: 'none',
      saveHtmlAsFile: true,
      saveMarkdown: false,
    }, { memory: RUN_MEMORY_MB });
  } catch (err) {
    console.warn(`[fetchViaApify] actor run failed for ${url}: ${err.message}`);
    return null;
  } finally {
    releaseSlot();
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
