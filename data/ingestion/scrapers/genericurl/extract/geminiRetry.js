// Shared generateContent wrapper for the genericurl LLM tiers.
//
// gemini-flash-latest intermittently answers 503 "high demand" (seen
// repeatedly during the museum-source rollout). A short retry, then a
// fallback model, before giving up — a transient capacity blip shouldn't
// cost a source its run. Non-transient errors (bad request, auth) are
// thrown immediately.

// 503 "high demand" spells observed live lasted well past a few seconds.
const BACKOFF_MS = [5_000, 15_000, 30_000];

function isTransient(err) {
  // 'fetch failed' / socket resets: seen live with 4 sources extracting
  // in parallel — a network blip, not a bad request.
  return /\b(503|429|500|UNAVAILABLE|RESOURCE_EXHAUSTED|INTERNAL|overloaded|high demand|fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|terminated)\b/i.test(String(err?.message ?? err) + String(err?.cause?.code ?? ''));
}

/**
 * @param ai      GoogleGenAI instance
 * @param models  model ids to try in order, e.g. ['gemini-flash-latest', 'gemini-flash-latest', 'gemini-flash-lite-latest']
 * @param params  generateContent params minus `model`
 */
export async function generateWithRetry(ai, models, params) {
  for (let i = 0; i < models.length; i++) {
    try {
      return await ai.models.generateContent({ ...params, model: models[i] });
    } catch (err) {
      if (!isTransient(err) || i === models.length - 1) throw err;
      await new Promise(r => setTimeout(r, BACKOFF_MS[Math.min(i, BACKOFF_MS.length - 1)]));
    }
  }
  return null;
}
