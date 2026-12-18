import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowSquareOutIcon, CalendarBlankIcon, MapPinIcon, SealCheckIcon, TicketIcon } from '@phosphor-icons/react/ssr';

import { getDuplicateVenueIds, getEventById, getEventCohosts, getEventsByVenueIds, getListingCredit, getOrganizerById, getSeriesOccurrences } from '@offmap/db';
import {
  buildDirectionsUrl,
  collapseSeries,
  eventCardLinksVenue,
  formatEventDateTime,
  formatPrice,
  getEventCtaLabel,
  getPosterAspect,
  ORGANIZER_SOURCE_NAME,
  organizerSocialLinks,
  otherEventsAtVenue,
  resolveDisplayImageUrl,
  rowSeriesKey,
  toOffmapEvent,
} from '@offmap/shared';

import { DetailHero } from '@/components/detail/detail-hero';
import { DetailPanel } from '@/components/detail/detail-panel';
import { FactCard } from '@/components/detail/fact-card';
import { TrackEventView, TrackedLinkButton } from '@/components/detail/track-event';
import { FollowButton } from '@/components/organizer/follow-button';
import { MusicPlayer } from '@/components/organizer/music-player';
import { SocialLinks } from '@/components/organizer/social-links';
import { EventCard } from '@/components/home/event-card';
import { AddPhotoButton } from '@/components/reviews/add-photo-button';
import { PhotoGallery } from '@/components/reviews/photo-gallery';
import { ReviewsSection } from '@/components/reviews/reviews-section';
import { GoingButton } from '@/components/ui/going-button';
import { Pill } from '@/components/ui/pill';
import { CategoryIcon } from '@/lib/icons';
import { getServerSupabase } from '@/lib/supabase/server';
import { AddToRouteBar } from '@/components/detail/add-to-route-bar';
import { AddToCalendar } from '@/components/detail/add-to-calendar';
import { SeriesDates } from '@/components/detail/series-dates';

import styles from './page.module.css';
import railStyles from '@/components/ui/card-rail.module.css';

// How many other events/exhibits the "More at {venue}" rail shows.
const MORE_AT_VENUE_LIMIT = 8;

export const revalidate = 300;

type PageProps = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { id } = await params;
  const row = await getEventById(await getServerSupabase(), id);
  if (!row) return { title: 'Event not found — OFFMAP' };
  return { title: `${row.title} — OFFMAP`, description: row.description ?? undefined };
}

export default async function EventDetailPage({ params }: PageProps) {
  const { id } = await params;
  const supabase = await getServerSupabase();
  const row = await getEventById(supabase, id);
  if (!row) notFound();
  // Credits the event's own submitter only, never the venue's.
  const sharedBy = await getListingCredit(supabase, 'event', row.id);

  const event = toOffmapEvent(row);
  // Venue link (breadcrumb, location panel, "More at" rail): a Place always;
  // any other venue only while something else is on there.
  const linkVenue = eventCardLinksVenue(event.venue);
  const moreAtVenue = otherEventsAtVenue(event.venue) > 0 ? await getMoreAtVenue(event.venue.id, event.id, event.seriesKey) : [];
  // A repeating listing's other dates (lists show it once).
  const occurrences =
    event.series && event.seriesKey
      ? await getSeriesOccurrences(await getServerSupabase(), event.seriesKey).catch(() => [])
      : [];
  // RLS only returns approved organizers, so a suspended one simply drops
  // back to the plain "Presented by" text line.
  const [organizer, cohostRows] = event.organizerId
    ? await Promise.all([
        getOrganizerById(await getServerSupabase(), event.organizerId).catch(() => null),
        getEventCohosts(await getServerSupabase(), event.id).catch(() => []),
      ])
    : [null, []];
  const cohosts = cohostRows.filter((c) => c.status === 'accepted' && c.organizers).map((c) => c.organizers!);
  const accent = event.category?.accent ?? 'mint';
  const directionsUrl = buildDirectionsUrl(event.venue.address);
  const ctaLabel = getEventCtaLabel(event);
  const posterAspect = getPosterAspect(event.sourceName);
  // Same fallback order as toOffmapEvent's own imageUrl (own photo, then the
  // venue's) but also considers each side's community-uploaded photo —
  // toOffmapEvent's collapsed imageUrl string can't express that fallback,
  // so it's recomputed here from the raw row instead.
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
  const displayImageUrl =
    resolveDisplayImageUrl(row, supabaseUrl) ?? resolveDisplayImageUrl(row.venues, supabaseUrl);

  const cityRegion = [event.venue.city, event.venue.region].filter(Boolean).join(', ');
  const routeStop =
    event.venue.latitude != null && event.venue.longitude != null
      ? {
          key: `event:${event.id}`,
          label: event.title,
          sublabel: event.venue.name,
          lat: event.venue.latitude,
          lng: event.venue.longitude,
          eventId: event.id,
        }
      : null;
  const crumbs = [cityRegion, event.venue.neighborhood, event.venue.name].filter(Boolean) as string[];

  return (
    <main className={`container ${styles.page}`}>
      <AddToRouteBar stop={routeStop} />
      {crumbs.length > 0 ? (
        <nav className={styles.breadcrumbs} aria-label="Breadcrumb">
          {crumbs.map((crumb, i) => (
            <span key={i}>
              {i === crumbs.length - 1 && linkVenue ? (
                <Link href={`/venue/${event.venue.id}`}>{crumb}</Link>
              ) : (
                crumb
              )}
              {i < crumbs.length - 1 ? <span className={styles.crumbSep}>/</span> : null}
            </span>
          ))}
        </nav>
      ) : null}

      <div className={styles.layout}>
        <div className={styles.media}>
          <DetailHero
            imageUrl={displayImageUrl}
            accent={accent}
            icon={
              event.category ? (
                <CategoryIcon category={event.category.id} size={64} />
              ) : (
                <MapPinIcon weight="duotone" size={64} />
              )
            }
            kind="event"
            id={event.id}
            aspect={posterAspect}
            sharedBy={sharedBy}
          />
          {!displayImageUrl ? (
            <div className={styles.addPhotoRow}>
              <AddPhotoButton kind="event" id={event.id} />
            </div>
          ) : null}
        </div>

        <div className={styles.main}>
          <div className={styles.pillRow}>
            <Pill accent={accent}>{event.category?.label ?? 'Event'}</Pill>
            {event.isFeatured ? <Pill accent="gold">Featured</Pill> : null}
            {event.ageRestriction ? <Pill accent="coral">{event.ageRestriction}</Pill> : null}
          </div>

          <h1 className={styles.title}>{event.title}</h1>

          {organizer ? (
            <div className={styles.organizerBlock}>
              <p className={styles.organizer}>
                Presented by{' '}
                <Link href={`/organizer/${organizer.slug}`} className={styles.organizerLink}>
                  {organizer.display_name}
                </Link>
                {organizer.verified ? (
                  <SealCheckIcon weight="fill" size={15} className={styles.verified} aria-label="Verified organizer" />
                ) : null}
                {cohosts.map((c, i) => (
                  <span key={c.id}>
                    {i === 0 ? ' with ' : i === cohosts.length - 1 ? ' & ' : ', '}
                    <Link href={`/organizer/${c.slug}`} className={styles.organizerLink}>
                      {c.display_name}
                    </Link>
                  </span>
                ))}
              </p>
              <div className={styles.organizerActions}>
                <FollowButton organizerId={organizer.id} organizerName={organizer.display_name} size="sm" />
                <SocialLinks links={organizerSocialLinks(organizer)} eventId={event.id} />
              </div>
              {organizer.organizer_type === 'musician_dj' ? <MusicPlayer organizer={organizer} compact /> : null}
            </div>
          ) : event.organizerName ? (
            <p className={styles.organizer}>Presented by {event.organizerName}</p>
          ) : null}

          <div className={styles.factGrid}>
            <FactCard
              accent={accent}
              label={event.kind === 'exhibition' ? 'On view' : 'Date & time'}
              value={formatEventDateTime(event.startTime, event.endTime, event.kind)}
              icon={<CalendarBlankIcon weight="regular" size={15} />}
            />
            <FactCard
              accent={accent}
              label="Price"
              value={formatPrice(event.priceText, event.isFree)}
              icon={<TicketIcon weight="regular" size={15} />}
            />
          </div>

          {event.series ? <SeriesDates currentId={event.id} series={event.series} occurrences={occurrences} /> : null}

          <div className={styles.ctaRow}>
            <TrackedLinkButton
              eventId={event.id}
              kind="link_click"
              href={event.websiteUrl}
              target="_blank"
              rel="noopener"
              variant="primary"
              block
            >
              <TicketIcon weight="regular" size={14} />
              {ctaLabel}
            </TrackedLinkButton>
            <GoingButton eventId={event.id} initialCount={event.goingCount} />
          </div>
          <AddToCalendar
            event={{
              id: event.id,
              title: event.title,
              description: event.description,
              startTime: event.startTime,
              endTime: event.endTime,
              kind: event.kind,
              location: [event.venue.name, event.venue.address].filter(Boolean).join(', '),
              url: event.websiteUrl,
            }}
            point={
              event.venue.latitude != null && event.venue.longitude != null
                ? { lat: event.venue.latitude, lng: event.venue.longitude }
                : null
            }
          />
          <TrackEventView eventId={event.id} />

          {event.tags.length > 0 ? (
            <div className={styles.section}>
              <h4>Tags</h4>
              <div className={styles.chipRow}>
                {event.tags.map((tag) => (
                  <Pill key={tag} accent={accent}>
                    {tag}
                  </Pill>
                ))}
              </div>
            </div>
          ) : null}

          {event.description ? (
            <div className={styles.section}>
              <h4>About</h4>
              <p>{event.description}</p>
            </div>
          ) : null}

          <ReviewsSection kind="event" id={event.id} />

          <DetailPanel label="Venue & location" icon={<MapPinIcon weight="regular" size={14} />}>
            {linkVenue ? (
              <Link href={`/venue/${event.venue.id}`} className={styles.venueName}>
                {event.venue.name}
              </Link>
            ) : (
              <p className={styles.venueName}>{event.venue.name}</p>
            )}
            <p className={styles.panelAddress}>
              {event.venue.address}
              {event.venue.neighborhood ? <span>{event.venue.neighborhood}</span> : null}
            </p>
            <TrackedLinkButton
              eventId={event.id}
              kind="directions_click"
              href={directionsUrl}
              target="_blank"
              rel="noopener"
              variant="secondary"
              block
              className={styles.directionsBtn}
            >
              Directions
            </TrackedLinkButton>
          </DetailPanel>

          {event.sourceName && event.sourceName !== ORGANIZER_SOURCE_NAME ? (
            <p className={styles.sourceLine}>
              Listed via{' '}
              <a href={row.source_url} target="_blank" rel="noopener">
                {event.sourceName}
                <ArrowSquareOutIcon weight="bold" size={11} />
              </a>
              {event.externalId ? ` · Listing ID: ${event.externalId}` : ''}
            </p>
          ) : null}

          <PhotoGallery kind="event" id={event.id} name={event.title} />
        </div>
      </div>

      {moreAtVenue.length > 0 ? (
        <section className={railStyles.rowSection} aria-labelledby="more-at-venue">
          <div className={railStyles.rowHead}>
            <h3 id="more-at-venue" className={railStyles.rowTitle}>
              More at {event.venue.name}
            </h3>
            <span className={railStyles.rowSubtitle}>{moreAtVenue.length} happening</span>
            <Link href={`/venue/${event.venue.id}`} className={styles.moreAtVenueLink}>
              See everything here →
            </Link>
          </div>
          <div className={railStyles.rail}>
            {moreAtVenue.slice(0, MORE_AT_VENUE_LIMIT).map((other) => (
              <EventCard key={other.id} event={other} hideVenue />
            ))}
          </div>
        </section>
      ) : null}
    </main>
  );
}

// Other live events/exhibits at this venue. Same duplicate-row cluster
// lookup as the venue page, so this rail and that page list the same
// events. A failure just hides the rail.
async function getMoreAtVenue(venueId: number, excludeEventId: number, excludeSeriesKey: string | null) {
  try {
    const supabase = await getServerSupabase();
    const venueIds = await getDuplicateVenueIds(supabase, venueId);
    const rows = await getEventsByVenueIds(supabase, venueIds);
    // Other things here: not this event's own other dates (those are in
    // "More dates"), and each other series once.
    const others = rows.filter((r) => r.id !== excludeEventId && !(excludeSeriesKey && r.series_key === excludeSeriesKey));
    return collapseSeries(others, rowSeriesKey).map(toOffmapEvent);
  } catch {
    return [];
  }
}
