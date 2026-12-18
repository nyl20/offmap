import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ClockIcon, MapPinIcon, PhoneIcon } from '@phosphor-icons/react/ssr';

import { getDuplicateVenueIds, getEventsByVenueIds, getListingCredit, getVenueById } from '@offmap/db';
import {
  buildDirectionsUrl,
  isOnView,
  resolveDisplayImageUrl,
  splitVenueHoursRows,
  collapseSeries,
  rowSeriesKey,
  toOffmapEvent,
  venuePrimaryCategory,
  venueRowHasPage,
} from '@offmap/shared';

import { ActionButtons } from '@/components/detail/action-buttons';
import { DetailHero } from '@/components/detail/detail-hero';
import { DetailPanel } from '@/components/detail/detail-panel';
import { FactCard } from '@/components/detail/fact-card';
import { EventCard } from '@/components/home/event-card';
import { AddPhotoButton } from '@/components/reviews/add-photo-button';
import { PhotoGallery } from '@/components/reviews/photo-gallery';
import { ReviewsSection } from '@/components/reviews/reviews-section';
import { Pill } from '@/components/ui/pill';
import { CategoryIcon } from '@/lib/icons';
import { getServerSupabase } from '@/lib/supabase/server';
import { AddToRouteBar } from '@/components/detail/add-to-route-bar';

import styles from './page.module.css';
import railStyles from '@/components/ui/card-rail.module.css';

export const revalidate = 300;

type PageProps = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { id } = await params;
  const venue = await getVenueById(await getServerSupabase(), id);
  if (!venue || !venueRowHasPage(venue)) return { title: 'Spot not found — OFFMAP' };
  const isPlace = venue.is_permanent && !venue.is_host_only;
  // A host location's page is only a list of what's on there right now —
  // not something search engines should index as a destination.
  if (!isPlace) return { title: `Events at ${venue.name} — OFFMAP`, robots: { index: false } };
  return { title: `${venue.name} — OFFMAP`, description: venue.description ?? undefined };
}

export default async function VenueDetailPage({ params }: PageProps) {
  const { id } = await params;
  const supabase = await getServerSupabase();
  const venue = await getVenueById(supabase, id);
  // Two modes (see venueHasPage in @offmap/shared):
  //  - Place (permanent, not host-only): the full page below.
  //  - Host location (a café hosting a book club, a library branch, a rec
  //    center): only while something is on there — a light "event location"
  //    page listing it, with no reviews/photos/save, so it doesn't read as a
  //    destination. With nothing on, it has no page at all.
  if (!venue || !venueRowHasPage(venue)) notFound();
  const isPlace = venue.is_permanent && !venue.is_host_only;

  // Events may be scraped against a different (duplicate) venues row for
  // this same real-world place than the one search/this page resolved to —
  // see getDuplicateVenueIds for why. Query events across the whole
  // cluster, not just venue.id.
  // "shared by @username" sticker: the community member whose approved
  // /suggest submission put this place on the map (null for everything else).
  const [duplicateVenueIds, sharedBy] = await Promise.all([
    getDuplicateVenueIds(supabase, venue.id),
    getListingCredit(supabase, 'venue', venue.id),
  ]);
  const eventRows = await getEventsByVenueIds(supabase, duplicateVenueIds);
  // Exhibitions already open get their own "On view" rail (soonest-closing
  // first); everything else — including shows that haven't opened yet — is
  // "upcoming".
  // One card per repeating listing (its next date + "Daily · through …").
  const allEvents = collapseSeries(eventRows, rowSeriesKey).map(toOffmapEvent);
  const onViewEvents = allEvents
    .filter((event) => isOnView(event))
    .sort((a, b) => (a.endTime ?? '').localeCompare(b.endTime ?? ''));
  const upcomingEvents = allEvents.filter((event) => !isOnView(event));

  const category = venuePrimaryCategory(venue);
  const accent = category?.accent ?? 'lavender';
  const hoursRows = splitVenueHoursRows(venue.venue_opening_hours);
  const directionsUrl = buildDirectionsUrl(venue.address);
  const displayImageUrl = resolveDisplayImageUrl(venue, process.env.NEXT_PUBLIC_SUPABASE_URL ?? '');

  const routeStop =
    venue.latitude != null && venue.longitude != null
      ? {
          key: `venue:${venue.id}`,
          label: venue.name,
          sublabel: venue.neighborhood ?? venue.address ?? undefined,
          lat: venue.latitude,
          lng: venue.longitude,
          venueId: venue.id,
        }
      : null;

  const rails = (
    <>
      {onViewEvents.length > 0 ? (
        <div className={railStyles.rowSection}>
          <div className={railStyles.rowHead}>
            <h3 className={railStyles.rowTitle}>On view now</h3>
          </div>
          <div className={railStyles.rail}>
            {onViewEvents.map((event) => (
              <EventCard key={event.id} event={event} hideVenue />
            ))}
          </div>
        </div>
      ) : null}

      {upcomingEvents.length > 0 ? (
        <div className={railStyles.rowSection}>
          <div className={railStyles.rowHead}>
            <h3 className={railStyles.rowTitle}>Upcoming events here</h3>
          </div>
          <div className={railStyles.rail}>
            {upcomingEvents.map((event) => (
              <EventCard key={event.id} event={event} hideVenue />
            ))}
          </div>
        </div>
      ) : null}
    </>
  );

  if (!isPlace) {
    return (
      <main className={`container ${styles.page}`}>
        <AddToRouteBar stop={routeStop} />
        <div className={styles.body}>
          <div className={styles.layout}>
            <div className={styles.main}>
              <Pill accent={accent}>Event location</Pill>
              <h1 className={styles.title}>{venue.name}</h1>

              <div className={styles.venueRow}>
                <MapPinIcon weight="regular" size={15} />
                <span>
                  {venue.address}
                  {venue.neighborhood ? ` · ${venue.neighborhood}` : ''}
                </span>
              </div>

              {rails}
            </div>

            <aside className={styles.side}>
              <DetailPanel label="Location" icon={<MapPinIcon weight="regular" size={14} />}>
                <p className={styles.panelAddress}>
                  {venue.address}
                  {venue.neighborhood ? <span>{venue.neighborhood}</span> : null}
                </p>
              </DetailPanel>

              <ActionButtons websiteUrl={null} directionsUrl={directionsUrl} />
            </aside>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className={`container ${styles.page}`}>
      <AddToRouteBar stop={routeStop} />
      <DetailHero
        imageUrl={displayImageUrl}
        accent={accent}
        icon={category ? <CategoryIcon category={category.id} size={64} /> : <MapPinIcon weight="duotone" size={64} />}
        kind="venue"
        id={venue.id}
        sharedBy={sharedBy}
      />
      {!displayImageUrl ? (
        <div className={styles.addPhotoRow}>
          <AddPhotoButton kind="venue" id={venue.id} />
        </div>
      ) : null}

      <div className={styles.body}>
        <div className={styles.layout}>
          <div className={styles.main}>
            <Pill accent={accent}>{category?.label ?? 'Permanent spot'}</Pill>
            <h1 className={styles.title}>{venue.name}</h1>

            <div className={styles.venueRow}>
              <MapPinIcon weight="regular" size={15} />
              <span>
                {venue.address}
                {venue.neighborhood ? ` · ${venue.neighborhood}` : ''}
              </span>
            </div>

            {venue.sub_categories.length > 0 ? (
              <div className={styles.chipRow}>
                {venue.sub_categories.map((sub) => (
                  <Pill key={sub} accent={accent}>
                    {sub}
                  </Pill>
                ))}
              </div>
            ) : null}

            {venue.description ? (
              <div className={styles.section}>
                <h4>About</h4>
                <p>{venue.description}</p>
              </div>
            ) : null}

            {rails}

            <ReviewsSection kind="venue" id={venue.id} />
            <PhotoGallery kind="venue" id={venue.id} name={venue.name} />
          </div>

          <aside className={styles.side}>
            {venue.phone ? (
              <FactCard
                accent={accent}
                label="Phone"
                value={venue.phone}
                icon={<PhoneIcon weight="regular" size={15} />}
              />
            ) : null}

            <DetailPanel label="Hours" icon={<ClockIcon weight="regular" size={14} />}>
              {hoursRows.length > 0 ? (
                <ul className={styles.hoursList}>
                  {hoursRows.map((row, i) => (
                    <li key={i}>{row}</li>
                  ))}
                </ul>
              ) : (
                <p className={styles.panelMuted}>Not listed</p>
              )}
            </DetailPanel>

            <DetailPanel label="Location" icon={<MapPinIcon weight="regular" size={14} />}>
              <p className={styles.panelAddress}>
                {venue.address}
                {venue.neighborhood ? <span>{venue.neighborhood}</span> : null}
              </p>
            </DetailPanel>

            <ActionButtons websiteUrl={venue.website_url} directionsUrl={directionsUrl} />
          </aside>
        </div>
      </div>
    </main>
  );
}
