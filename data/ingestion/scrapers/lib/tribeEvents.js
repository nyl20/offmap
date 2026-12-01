// Shared fetch/pagination helper for any site running WordPress's "The
// Events Calendar" (Tribe) plugin — one of the most common WordPress event
// plugins, so likely to recur across future one-off venue/org links in
// either market. Deliberately does NOT map results to this app's row shape
// — each site-specific scraper (e.g. easternmarket.js) owns that, same
// division of labor as utils.js's free-text helpers vs. each scraper's own
// row-building.

import fetch from 'node-fetch';

const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept': 'application/json',
};

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Fetches every upcoming event from a Tribe Events Calendar REST API
 * (`{baseUrl}/wp-json/tribe/events/v1/events`), following the response's
 * own `total_pages`, capped at `maxPages` as a safety net (same pagination
 * convention as nycparks.js). Returns Tribe's raw event objects, unmapped.
 */
export async function fetchTribeEvents(baseUrl, { maxPages = 20, perPage = 50 } = {}) {
  const events = [];
  let page = 1;
  let totalPages = 1;

  do {
    const url = `${baseUrl}/wp-json/tribe/events/v1/events?page=${page}&per_page=${perPage}`;
    let res;
    try {
      res = await fetch(url, { headers: BROWSER_HEADERS });
    } catch (err) {
      console.warn(`[tribeEvents] ${url} fetch failed: ${err.message}`);
      break;
    }
    if (res.status === 403 || res.status === 429) {
      console.warn(`[tribeEvents] ${url} blocked (HTTP ${res.status})`);
      break;
    }
    if (!res.ok) {
      console.warn(`[tribeEvents] ${url} → HTTP ${res.status}`);
      break;
    }

    let json;
    try { json = await res.json(); } catch { break; }

    const pageEvents = json?.events ?? [];
    events.push(...pageEvents);
    totalPages = json?.total_pages ?? 1;
    if (!pageEvents.length) break;

    page++;
    if (page <= totalPages && page <= maxPages) await sleep(300);
  } while (page <= totalPages && page <= maxPages);

  return events;
}
