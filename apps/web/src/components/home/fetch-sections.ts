import type { SupabaseClient } from '@supabase/supabase-js';

import type { VenueRow } from '@offmap/db';
import { getUpcomingEvents, getVenues } from '@offmap/db';
import { CATEGORIES, toOffmapEvent, type CategoryMeta, type OffmapEvent } from '@offmap/shared';

export type Section = { category: CategoryMeta; events: OffmapEvent[]; places: VenueRow[] };

const PREVIEW_LIMIT = 8;

// Shared between page.tsx (server, always the default market) and
// home-experience.tsx (client, re-run whenever the switcher picks a
// different market) so this per-category fetch loop isn't duplicated.
export async function fetchSections(supabase: SupabaseClient, market: string): Promise<Section[]> {
  const results = await Promise.all(
    CATEGORIES.map(async (category) => {
      const [eventRows, places] = await Promise.all([
        getUpcomingEvents(supabase, { category: category.id, limit: PREVIEW_LIMIT, market }),
        // onlyGeocoded: false — Home lists places, it doesn't need map
        // coordinates the way Discover's pins do.
        getVenues(supabase, { category: category.id, onlyGeocoded: false, limit: PREVIEW_LIMIT, market }),
      ]);
      return { category, events: eventRows.map(toOffmapEvent), places };
    })
  );

  // Categories with neither an upcoming event nor a place right now are
  // hidden from the homepage rather than rendering an empty rail — Discover
  // still lists all 12 in its filter chips.
  return results.filter((section) => section.events.length > 0 || section.places.length > 0);
}
