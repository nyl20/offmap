'use client';

import { useEffect, useRef, useState } from 'react';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/ssr';

import { getExhibitionsOnView, getUpcomingEvents, getVenues, searchEvents, searchVenues } from '@offmap/db';
import type { VenueRow } from '@offmap/db';
import { DEFAULT_MARKET_SLUG, expandQuery, getCategoryMeta, toOffmapEvent, type OffmapCategory, type OffmapEvent } from '@offmap/shared';

import { useSortedByCategoryOrder } from '@/lib/category-order';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { useMarket } from '@/lib/market-context';
import { useAutoTour } from '@/components/tour/tour-provider';
import { CardRail } from '@/components/ui/card-rail';
import { EmptyState } from '@/components/ui/empty-state';
import { SegmentedToggle } from '@/components/ui/segmented-toggle';

import { CategoryChips } from './category-chips';
import { CategoryDrilldown } from './category-drilldown';
import { EventCard } from './event-card';
import { fetchSections, ON_VIEW_CATEGORY, PREVIEW_LIMIT, type Section } from './fetch-sections';
import { MoreCard } from './more-card';
import { PlaceCard } from './place-card';
import { SearchBar } from './search-bar';
import styles from './home-experience.module.css';

type KindFilter = 'all' | 'events' | 'places';

const KIND_ITEMS = [
  { key: 'all', label: 'All' },
  { key: 'events', label: 'Events' },
  { key: 'places', label: 'Places' },
];

const DRILLDOWN_LIMIT = 60;

const getSectionCategoryId = (section: Section) => section.category.id;
const SEARCH_LIMIT = 24;

export function HomeExperience({ sections: initialSections }: { sections: Section[] }) {
  const { market } = useMarket();
  // Seeded from the SSR'd default-market sections (page.tsx), then
  // re-fetched client-side whenever the switcher picks a different market —
  // mirrors discover-experience.tsx's same pattern for venues.
  const [unsortedSections, setSections] = useState(initialSections);
  // Fetched (and SSR'd) in canonical order; the signed-in user's ranking
  // from sign-up / account settings decides the order they're shown in.
  const sections = useSortedByCategoryOrder(unsortedSections, getSectionCategoryId);
  const isFirstMarketRenderRef = useRef(true);
  useEffect(() => {
    if (isFirstMarketRenderRef.current) {
      isFirstMarketRenderRef.current = false;
      if (market === DEFAULT_MARKET_SLUG) return;
    }
    let cancelled = false;
    (async () => {
      try {
        const supabase = getBrowserSupabase();
        const next = await fetchSections(supabase, market);
        if (!cancelled) setSections(next);
      } catch (err) {
        console.error('fetchSections (market switch) failed', err);
        if (!cancelled) setSections([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [market]);

  const [kindFilter, setKindFilter] = useState<KindFilter>('all');

  const [searchTerm, setSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState<{ events: OffmapEvent[]; places: VenueRow[] } | null>(null);
  const [searching, setSearching] = useState(false);

  const [drilldownCategory, setDrilldownCategory] = useState<OffmapCategory | null>(null);
  const [drilldownData, setDrilldownData] = useState<{ events: OffmapEvent[]; places: VenueRow[] }>({
    events: [],
    places: [],
  });
  const [drilldownLoading, setDrilldownLoading] = useState(false);

  // Each keystroke (debounced) starts a search; only the latest may write,
  // so a slow response for "jaz" can't replace the results for "jazz".
  const searchSeqRef = useRef(0);

  async function handleSearch(term: string) {
    const seq = ++searchSeqRef.current;
    setSearchTerm(term);
    if (!term.trim()) {
      setSearchResults(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    try {
      const supabase = getBrowserSupabase();
      // expandQuery handles plurals, synonyms and descriptions ("old
      // clothes" → thrift shops) — see packages/shared/src/search.ts.
      const query = expandQuery(term);
      const [eventRows, places] = await Promise.all([
        searchEvents(supabase, query, { limit: SEARCH_LIMIT, market }),
        searchVenues(supabase, query, { limit: SEARCH_LIMIT, market }),
      ]);
      if (seq !== searchSeqRef.current) return;
      setSearchResults({ events: eventRows.map(toOffmapEvent), places });
    } catch (err) {
      if (seq !== searchSeqRef.current) return;
      console.error('search failed', err);
      setSearchResults({ events: [], places: [] });
    } finally {
      if (seq === searchSeqRef.current) setSearching(false);
    }
  }

  async function handleSelectCategory(id: OffmapCategory | null) {
    setDrilldownCategory(id);
    if (id === null) return;
    setDrilldownLoading(true);
    try {
      const supabase = getBrowserSupabase();
      const [eventRows, onViewRows, places] = await Promise.all([
        getUpcomingEvents(supabase, { category: id, limit: DRILLDOWN_LIMIT, market }),
        // Exhibitions already open lead the museums drilldown — see
        // fetch-sections.ts ON_VIEW_CATEGORY.
        id === ON_VIEW_CATEGORY ? getExhibitionsOnView(supabase, { market, limit: DRILLDOWN_LIMIT }) : Promise.resolve([]),
        getVenues(supabase, { category: id, onlyGeocoded: false, limit: DRILLDOWN_LIMIT, market }),
      ]);
      setDrilldownData({ events: [...onViewRows, ...eventRows].map(toOffmapEvent), places });
    } catch (err) {
      console.error('category fetch failed', err);
      setDrilldownData({ events: [], places: [] });
    } finally {
      setDrilldownLoading(false);
    }
  }

  // A rail's "More" tile opens the same drilldown as the category circles,
  // but it's tapped from further down the page — scroll up so the drilldown
  // isn't opened mid-scroll.
  function handleMore(id: OffmapCategory) {
    window.scrollTo({ top: 0 });
    void handleSelectCategory(id);
  }

  useAutoTour('welcome');

  const isSearchMode = searchTerm.trim().length > 0;
  const drilldownMeta = drilldownCategory ? getCategoryMeta(drilldownCategory) : null;

  return (
    <div>
      <div className={styles.searchRow}>
        <div className={styles.searchWrap} data-tour="home-search">
          <SearchBar onSearch={handleSearch} />
        </div>
        <SegmentedToggle
          items={KIND_ITEMS}
          activeKey={kindFilter}
          onChange={(key) => setKindFilter(key as KindFilter)}
          size="sm"
          aria-label="Filter by kind"
        />
      </div>

      {isSearchMode ? (
        searching && !searchResults ? (
          <EmptyState icon={<MagnifyingGlassIcon weight="duotone" size={32} />} title="Searching…" />
        ) : (
          <SearchResults results={searchResults} term={searchTerm} kindFilter={kindFilter} />
        )
      ) : drilldownMeta ? (
        <CategoryDrilldown
          category={drilldownMeta}
          events={drilldownData.events}
          places={drilldownData.places}
          loading={drilldownLoading}
          kindFilter={kindFilter}
          onBack={() => handleSelectCategory(null)}
        />
      ) : (
        <div data-tour="home-rails">
          <CategoryChips categories={sections.map((s) => s.category)} activeId={null} onSelect={handleSelectCategory} />
          {sections.map((section) => {
            const showEvents = kindFilter !== 'places' && section.events.length > 0;
            const showOnView = kindFilter !== 'places' && section.onView.length > 0;
            const showPlaces = kindFilter !== 'events' && section.places.length > 0;
            if (!showEvents && !showOnView && !showPlaces) return null;
            return (
              <div key={section.category.id}>
                {showEvents ? (
                  <CardRail title={section.category.label}>
                    {section.events.map((event) => (
                      <EventCard key={event.id} event={event} />
                    ))}
                    {section.events.length >= PREVIEW_LIMIT ? (
                      <MoreCard label={section.category.label} onClick={() => handleMore(section.category.id)} />
                    ) : null}
                  </CardRail>
                ) : null}
                {showOnView ? (
                  <CardRail title="On view now">
                    {section.onView.map((event) => (
                      <EventCard key={event.id} event={event} />
                    ))}
                    {section.onView.length >= PREVIEW_LIMIT ? (
                      <MoreCard label={section.category.label} onClick={() => handleMore(section.category.id)} />
                    ) : null}
                  </CardRail>
                ) : null}
                {showPlaces ? (
                  <CardRail title={`${section.category.label} Spots`}>
                    {section.places.map((venue) => (
                      <PlaceCard key={venue.id} venue={venue} />
                    ))}
                    {section.places.length >= PREVIEW_LIMIT ? (
                      <MoreCard label={section.category.label} onClick={() => handleMore(section.category.id)} />
                    ) : null}
                  </CardRail>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function SearchResults({
  results,
  term,
  kindFilter,
}: {
  results: { events: OffmapEvent[]; places: VenueRow[] } | null;
  term: string;
  kindFilter: KindFilter;
}) {
  const events = kindFilter !== 'places' ? (results?.events ?? []) : [];
  const places = kindFilter !== 'events' ? (results?.places ?? []) : [];

  if (events.length === 0 && places.length === 0) {
    return (
      <EmptyState icon={<MagnifyingGlassIcon weight="duotone" size={32} />} title={`No matches for "${term}"`} subtitle="Try a different word, or browse by category below." />
    );
  }

  return (
    <>
      {events.length > 0 ? (
        <CardRail title={`Events for "${term}"`}>
          {events.map((event) => (
            <EventCard key={event.id} event={event} />
          ))}
        </CardRail>
      ) : null}
      {places.length > 0 ? (
        <CardRail title={`Places for "${term}"`}>
          {places.map((venue) => (
            <PlaceCard key={venue.id} venue={venue} />
          ))}
        </CardRail>
      ) : null}
    </>
  );
}
