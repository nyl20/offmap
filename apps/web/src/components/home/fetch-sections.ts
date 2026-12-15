import type { SupabaseClient } from '@supabase/supabase-js';

import type { EventTimeWindow, VenueRow } from '@offmap/db';
import { getExhibitionsOnView, getUpcomingEvents, getVenues } from '@offmap/db';
import { CATEGORIES, collapseSeries, rowSeriesKey, toOffmapEvent, type CategoryMeta, type OffmapCategory, type OffmapEvent, type TimedEvent } from '@offmap/shared';

export type Section = { category: CategoryMeta; events: OffmapEvent[]; onView: OffmapEvent[]; places: VenueRow[] };

// Exhibitions already open aren't "upcoming" (getUpcomingEvents keeps
// start_time >= now), so the museums section gets its own "On view now"
// rail from getExhibitionsOnView.
export const ON_VIEW_CATEGORY = 'Visual Arts & Museums';

// Exported so home-experience can tell a full rail (show its "More" tile)
// from one that already holds everything the category has.
export const PREVIEW_LIMIT = 8;

// Shared between page.tsx (server, always the default market) and
// home-experience.tsx (client, re-run whenever the switcher picks a
// different market) so this per-category fetch loop isn't duplicated.
export async function fetchSections(supabase: SupabaseClient, market: string): Promise<Section[]> {
  const results = await Promise.all(
    CATEGORIES.map(async (category) => {
      const [eventRows, onViewRows, places] = await Promise.all([
        getUpcomingEvents(supabase, { category: category.id, limit: PREVIEW_LIMIT, market }),
        category.id === ON_VIEW_CATEGORY
          ? getExhibitionsOnView(supabase, { market, limit: PREVIEW_LIMIT })
          : Promise.resolve([]),
        // onlyGeocoded: false — Home lists places, it doesn't need map
        // coordinates the way Discover's pins do.
        getVenues(supabase, { category: category.id, onlyGeocoded: false, limit: PREVIEW_LIMIT, market }),
      ]);
      // getUpcomingEvents already returns one row per series here; the
      // collapse also covers exhibitions and a series' fresh insert that
      // hasn't been through refresh_event_series yet.
      return {
        category,
        events: collapseSeries(eventRows, rowSeriesKey).map(toOffmapEvent),
        onView: collapseSeries(onViewRows, rowSeriesKey).map(toOffmapEvent),
        places,
      };
    })
  );

  // Categories with neither an upcoming event nor a place right now are
  // hidden from the homepage rather than rendering an empty rail — Discover
  // still lists all 12 in its filter chips.
  return results.filter((section) => section.events.length > 0 || section.onView.length > 0 || section.places.length > 0);
}

export type TimedSections = {
  /** Everything on during the window, all categories, in start order. */
  happening: OffmapEvent[];
  /** Per category: its events and shows on view during the window. */
  byCategory: Map<OffmapCategory, { events: OffmapEvent[]; onView: OffmapEvent[] }>;
};

// Rows the DB returns for a window are a rough cut (see serverWindow in
// @offmap/shared's when.ts); `matches` applies the exact rule, so fetch a
// little extra to still fill a rail after it.
const TIMED_OVERFETCH = 3;
export const HAPPENING_LIMIT = 24;

/** Home with a "When" pick: the rails' events for that window. Places
 * aren't time-bound, so they keep coming from fetchSections. */
export async function fetchTimedSections(
  supabase: SupabaseClient,
  market: string,
  window: EventTimeWindow,
  matches: (event: TimedEvent) => boolean
): Promise<TimedSections> {
  const keep = (rows: Awaited<ReturnType<typeof getUpcomingEvents>>, limit: number) =>
    // One entry per repeating listing, collapsed before the limit so a daily
    // series can't fill the rail.
    collapseSeries(rows.filter(matches), rowSeriesKey).slice(0, limit).map(toOffmapEvent);
  const [happeningRows, perCategory] = await Promise.all([
    getUpcomingEvents(supabase, {
      market,
      window,
      order: 'start',
      excludeExhibitions: true,
      limit: HAPPENING_LIMIT * TIMED_OVERFETCH,
    }),
    Promise.all(
      CATEGORIES.map(async (category) => {
        const [eventRows, onViewRows] = await Promise.all([
          getUpcomingEvents(supabase, {
            category: category.id,
            market,
            window,
            excludeExhibitions: true,
            limit: PREVIEW_LIMIT * TIMED_OVERFETCH,
          }),
          category.id === ON_VIEW_CATEGORY
            ? getExhibitionsOnView(supabase, { market, window, limit: PREVIEW_LIMIT })
            : Promise.resolve([]),
        ]);
        return [category.id, { events: keep(eventRows, PREVIEW_LIMIT), onView: keep(onViewRows, PREVIEW_LIMIT) }] as const;
      })
    ),
  ]);
  return { happening: keep(happeningRows, HAPPENING_LIMIT), byCategory: new Map(perCategory) };
}
