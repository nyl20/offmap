import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowSquareOutIcon, CalendarBlankIcon, MapPinIcon, SealCheckIcon, TicketIcon } from '@phosphor-icons/react/ssr';

import { getEventById, getEventCohosts, getOrganizerById } from '@offmap/db';
import {
  buildDirectionsUrl,
  formatEventDateTime,
  formatPrice,
  getEventCtaLabel,
  getPosterAspect,
  ORGANIZER_SOURCE_NAME,
  organizerSocialLinks,
  resolveDisplayImageUrl,
  toOffmapEvent,
} from '@offmap/shared';

import { DetailHero } from '@/components/detail/detail-hero';
import { DetailPanel } from '@/components/detail/detail-panel';
import { FactCard } from '@/components/detail/fact-card';
import { TrackEventView, TrackedLinkButton } from '@/components/detail/track-event';
import { FollowButton } from '@/components/organizer/follow-button';
import { MusicPlayer } from '@/components/organizer/music-player';
import { SocialLinks } from '@/components/organizer/social-links';
import { AddPhotoButton } from '@/components/reviews/add-photo-button';
import { PhotoGallery } from '@/components/reviews/photo-gallery';
import { ReviewsSection } from '@/components/reviews/reviews-section';
import { GoingButton } from '@/components/ui/going-button';
import { Pill } from '@/components/ui/pill';
import { CategoryIcon } from '@/lib/icons';
import { getServerSupabase } from '@/lib/supabase/server';

import styles from './page.module.css';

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
  const row = await getEventById(await getServerSupabase(), id);
  if (!row) notFound();

  const event = toOffmapEvent(row);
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
  const crumbs = [cityRegion, event.venue.neighborhood, event.venue.name].filter(Boolean) as string[];

  return (
    <main className={`container ${styles.page}`}>
      {crumbs.length > 0 ? (
        <nav className={styles.breadcrumbs} aria-label="Breadcrumb">
          {crumbs.map((crumb, i) => (
            <span key={i}>
              {i === crumbs.length - 1 && event.venue.isPermanent ? (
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
            {event.venue.isPermanent ? (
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
    </main>
  );
}
