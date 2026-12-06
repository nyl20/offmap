import { createClient } from '@supabase/supabase-js';

let _client = null;

const NETWORK_RETRIES = 4;
const NETWORK_RETRY_BASE_MS = 2000;

// Retries a request only when it never got a response at all (undici throws
// `TypeError: fetch failed` — DNS failure, ECONNRESET, socket dropped). HTTP
// error responses are returned untouched: those are real answers, not
// transport blips, and retrying them would just repeat the same error.
//
// Why this exists: the daily launchd run fires at 4am while the Mac is
// waking, and the network drops in and out (1.8k "fetch failed" lines in
// logs/scrape.log). Before this, one dropped Supabase call in
// logScrapeRunStart/Finish crashed the whole process, so geocoding,
// can_display, and completeness scoring never ran — e.g. 2026-11-30 and
// 2026-12-01 left ~600 events with completeness_score = 0.
//
// The writes this client makes are safe to repeat: upsert_venue upserts,
// insert_event is ON CONFLICT (source_url) DO NOTHING, recompute_* are
// idempotent. Worst case a retried scrape_runs insert leaves one extra
// unfinished log row.
async function fetchWithRetry(input, init) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(input, init);
    } catch (err) {
      if (attempt >= NETWORK_RETRIES || init?.signal?.aborted) throw err;
      const delay = NETWORK_RETRY_BASE_MS * 2 ** attempt; // 2s, 4s, 8s, 16s
      console.warn(`[db] network error (${err.cause?.code ?? err.message}) — retry ${attempt + 1}/${NETWORK_RETRIES} in ${delay / 1000}s`);
      await new Promise(r => setTimeout(r, delay));
    }
  }
}

// Server-side only — uses the service_role key, which bypasses RLS. Never
// expose this client or its key to a browser/mobile bundle.
export function getDb() {
  if (_client) return _client;

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY env variables are required');
  }

  _client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: fetchWithRetry },
  });

  return _client;
}
