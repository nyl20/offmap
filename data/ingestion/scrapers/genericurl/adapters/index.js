// Platform adapter registry. Order matters: exact-domain adapters are
// checked before the generic Webflow fingerprint, since a great many
// unrelated sites are Webflow-built and would otherwise shadow a more
// specific match (not relevant among these four today, but keeps the
// invariant explicit as more adapters are added).
import * as luma from './luma.js';
import * as eventbrite from './eventbrite.js';
import * as partiful from './partiful.js';
import * as elfsight from './elfsight.js';
import * as tribe from './tribe.js';
import * as googleCalendar from './googleCalendar.js';
import * as webflow from './webflow.js';

// Webflow's generic CMS fingerprint stays last — a Webflow site embedding
// an Elfsight events widget (bibliothequenyc.com, in fact) should match
// Elfsight's more specific, higher-confidence adapter first.
// Tribe (WordPress The Events Calendar) and an embedded public Google
// Calendar are markup fingerprints like Webflow's, but specific to an events
// feed, so they go before Webflow.
export const ADAPTERS = [luma, eventbrite, partiful, elfsight, tribe, googleCalendar, webflow];

export function findAdapter(url, html) {
  return ADAPTERS.find(a => a.matches(url, html)) ?? null;
}
