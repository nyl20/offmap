'use client';

import { useState } from 'react';
import type { CSSProperties } from 'react';
import Link from 'next/link';
import { MapPinIcon, RepeatIcon } from '@phosphor-icons/react/ssr';

import { eventCardLinksVenue, formatEventDateTime, formatSeriesSummary, otherEventsAtVenue } from '@offmap/shared';
import type { OffmapEvent } from '@offmap/shared';

import { CategoryIcon } from '@/lib/icons';
import { BeenButton } from '@/components/ui/been-button';
import { FavoriteButton } from '@/components/ui/favorite-button';
import styles from '@/components/ui/media-card.module.css';

type EventCardProps = {
  event: OffmapEvent;
  onFavoriteChange?: (saved: boolean) => void;
  // On the venue's own page every card is at that venue — don't repeat it.
  hideVenue?: boolean;
  /** Optional extra line under the venue (e.g. "12 going" on Saved). */
  note?: React.ReactNode;
};

export function EventCard({ event, onFavoriteChange, hideVenue = false, note }: EventCardProps) {
  const accent = event.category?.accent ?? 'mint';
  const [imageFailed, setImageFailed] = useState(false);
  // Some sources (Resident Advisor in particular) block hotlinking outright
  // — images.ra.co 403s any request without its own Referer — so a present
  // image_url is not a guarantee the <img> will actually load. Falls back to
  // the same icon tile used when there's no image_url at all.
  const showImage = event.imageUrl && !imageFailed;
  // A repeating listing is one card: its next date, then the pattern.
  const repeats = formatSeriesSummary(event.series);

  return (
    <div className={styles.card} data-tour="card">
      <Link href={`/event/${event.id}`} className={styles.cardLink}>
        <div className={styles.art}>
          {showImage ? (
            // Scraped image URLs span an unbounded set of source domains,
            // incompatible with next/image's remotePatterns allowlist.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={event.imageUrl!} alt="" loading="lazy" onError={() => setImageFailed(true)} />
          ) : (
            <div className={styles.fallback} style={{ '--fallback-tint': `var(--color-${accent}-soft)` } as CSSProperties}>
              {event.category ? <CategoryIcon category={event.category.id} size={36} /> : <MapPinIcon weight="duotone" size={36} />}
            </div>
          )}
          {!showImage && event.category ? <span className={styles.badge}>{event.category.shortLabel}</span> : null}
        </div>
        <p className={styles.title}>{event.title}</p>
        <span className={styles.meta}>{formatEventDateTime(event.startTime, event.endTime, event.kind)}</span>
        {repeats ? (
          <span className={styles.repeats}>
            <RepeatIcon weight="bold" size={11} aria-hidden />
            {repeats}
          </span>
        ) : null}
      </Link>
      {hideVenue ? null : <EventCardVenueLine event={event} />}
      {note ? <span className={styles.note}>{note}</span> : null}
      <FavoriteButton kind="event" id={event.id} onChange={onFavoriteChange} />
      <BeenButton kind="event" id={event.id} />
    </div>
  );
}

// The venue under an event/exhibit card. Links to the venue when it's a
// Place, or when other things are on there ("· 3 more here"); otherwise it's
// plain text — a venue page would only repeat this one event.
function EventCardVenueLine({ event }: { event: OffmapEvent }) {
  const { venue } = event;
  const more = otherEventsAtVenue(venue);
  if (!eventCardLinksVenue(venue)) {
    return (
      <span className={styles.venueLine}>
        <span className={styles.venueName}>{venue.name}</span>
      </span>
    );
  }
  return (
    <Link
      href={`/venue/${venue.id}`}
      className={styles.venueLine}
      aria-label={more > 0 ? `${venue.name}, ${more} more happening here` : venue.name}
    >
      <span className={styles.venueName}>{venue.name}</span>
      {more > 0 ? <span className={styles.venueMore}>· {more} more here</span> : null}
    </Link>
  );
}
