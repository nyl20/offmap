import fetch from 'node-fetch';

// Overpass endpoints, tried in order. overpass-api.de permanently banned this
// machine's IP (seen 2026-12-08) and answers HTTP 200 with
// {"error": "You are permanently banned..."} and no `elements`, which the
// scrapers used to read as an empty-but-successful result. It stays last in
// the list in case the ban is lifted or the runner moves to another host.
// Override with OVERPASS_URLS (comma-separated) in .env.
const DEFAULT_ENDPOINTS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.osm.ch/api/interpreter',
  'https://overpass-api.de/api/interpreter',
];

function endpoints() {
  const fromEnv = (process.env.OVERPASS_URLS ?? '').split(',').map(s => s.trim()).filter(Boolean);
  return fromEnv.length ? fromEnv : DEFAULT_ENDPOINTS;
}

// Overpass reports query failures in a few shapes, none of them an HTTP
// error: a JSON `error` field (bans), an XML/HTML error page (a mirror whose
// database is down answers "runtime error: open64 ..."), or a `remark` that
// starts with "runtime error" (timeouts / out of memory, partial result).
function overpassError(text, data) {
  if (!data) return `non-JSON response: ${text.slice(0, 160).replace(/\s+/g, ' ')}`;
  if (data.error) return String(data.error);
  if (!Array.isArray(data.elements)) return 'response has no elements array';
  if (/runtime error/i.test(data.remark ?? '')) return data.remark;
  return null;
}

/**
 * Runs an Overpass QL query, falling back through the mirrors until one
 * returns a usable result. Throws if all of them fail, so the runner logs a
 * failed source instead of a silent 0-venue run.
 *
 * Note: an empty `elements` array from a healthy mirror is returned as-is;
 * callers decide whether 0 results is suspicious for their query.
 */
export async function queryOverpass(query, { label = 'overpass', timeoutMs = 240_000 } = {}) {
  const failures = [];
  for (const url of endpoints()) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          // Overpass 406s a request with no Accept header.
          'Accept': 'application/json',
          'User-Agent': 'offmap-bot/1.0 (events discovery app)',
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      let data = null;
      try { data = JSON.parse(text); } catch { /* handled by overpassError */ }
      const problem = overpassError(text, data);
      if (problem) throw new Error(problem);
      if (data.remark) console.warn(`[${label}] Overpass remark from ${new URL(url).host} (possible truncation): ${data.remark}`);
      return { elements: data.elements, remark: data.remark ?? null, endpoint: url };
    } catch (err) {
      const msg = err.name === 'AbortError' ? `timed out after ${timeoutMs / 1000}s` : err.message;
      failures.push(`${new URL(url).host}: ${msg}`);
      console.warn(`[${label}] Overpass ${new URL(url).host} failed (${msg}), trying next mirror…`);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`all Overpass endpoints failed — ${failures.join(' | ')}`);
}
