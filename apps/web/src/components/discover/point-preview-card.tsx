'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { CSSProperties } from 'react';
import { ArrowsClockwiseIcon, ClockIcon, GlobeIcon, MapPinIcon, PhoneIcon, XIcon } from '@phosphor-icons/react/ssr';

import { getDuplicateVenueIds, getEventsByVenueIds } from '@offmap/db';
import type { VenueRow } from '@offmap/db';
import {
  collapseSeries,
  formatEventDateTime,
  formatVenueHours,
  getCurrentWeekdayLabel,
  isOnView,
  primaryCategory,
  rowSeriesKey,
  toOffmapEvent,
  venuePrimaryCategory,
} from '@offmap/shared';
import type { OffmapEvent } from '@offmap/shared';

import { CategoryIcon } from '@/lib/icons';
import { Pill } from '@/components/ui/pill';
import { getBrowserSupabase } from '@/lib/supabase/client';
import styles from './point-preview-card.module.css';

const DESCRIPTION_LIMIT = 160;
// How many events/exhibits the "Happening here" strip lists before "See all".
const HAPPENING_LIMIT = 3;

type PointPreviewCardProps = {
  venue: VenueRow;
  onDismiss: () => void;
  onOpen: (originRect: DOMRect) => void;
};

export function PointPreviewCard({ venue, onDismiss, onOpen }: PointPreviewCardProps) {
  const [flipped, setFlipped] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const happening = useHappeningHere(venue);

  const category = venuePrimaryCategory(venue);
  const accent = category?.accent ?? 'lavender';
  const showImage = venue.image_url && !imageFailed;
  const hours = formatVenueHours(venue.venue_opening_hours);
  const subtitle = `${venue.neighborhood ?? venue.address} · ${getCurrentWeekdayLabel()} · ${hours ?? 'Hours not listed'}`;
  const description = venue.description
    ? venue.description.length > DESCRIPTION_LIMIT
      ? `${venue.description.slice(0, DESCRIPTION_LIMIT).trimEnd()}…`
      : venue.description
    : null;

  function handleOpen() {
    if (!bodyRef.current) return;
    onOpen(bodyRef.current.getBoundingClientRect());
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleOpen();
    }
  }

  return (
    <div className={`${styles.cardOuter} ${flipped ? styles.flipped : ''}`}>
      <button type="button" className={`${styles.iconBtn} ${styles.close}`} aria-label="Close" onClick={onDismiss}>
        <XIcon weight="bold" size={13} />
      </button>
      <button
        type="button"
        className={`${styles.iconBtn} ${styles.flip}`}
        aria-label={flipped ? 'Show summary' : 'Show more details'}
        onClick={() => setFlipped((f) => !f)}
      >
        <ArrowsClockwiseIcon weight="bold" size={13} />
      </button>

      <div className={styles.cardInner}>
        <div
          ref={bodyRef}
          className={styles.face}
          onClick={handleOpen}
          role="button"
          tabIndex={0}
          onKeyDown={handleKeyDown}
        >
          <div className={styles.art}>
            {showImage ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={venue.image_url!} alt="" onError={() => setImageFailed(true)} />
            ) : (
              <div className={styles.fallback} style={{ '--fallback-tint': `var(--color-${accent}-soft)` } as CSSProperties}>
                {category ? <CategoryIcon category={category.id} size={30} /> : <MapPinIcon weight="duotone" size={30} />}
              </div>
            )}
            {category ? <span className={styles.badge}>{category.shortLabel}</span> : null}
          </div>
          <p className={styles.title}>{venue.name}</p>
          <span className={styles.subtitle}>{subtitle}</span>
        </div>

        <div
          className={`${styles.face} ${styles.back}`}
          onClick={handleOpen}
          role="button"
          tabIndex={0}
          onKeyDown={handleKeyDown}
        >
          <p className={styles.backTitle}>{venue.name}</p>
          {description ? <p className={styles.description}>{description}</p> : null}
          <div className={styles.factRow}>
            <ClockIcon weight="regular" size={14} />
            <span>{hours ?? 'Hours not listed'}</span>
          </div>
          {venue.website_url ? (
            <div className={styles.factRow}>
              <GlobeIcon weight="regular" size={14} />
              <span className={styles.truncate}>{venue.website_url}</span>
            </div>
          ) : null}
          {venue.phone ? (
            <div className={styles.factRow}>
              <PhoneIcon weight="regular" size={14} />
              <span>{venue.phone}</span>
            </div>
          ) : null}
          <div className={styles.chips}>
            {venue.categories.slice(0, 3).map((catId) => {
              const meta = primaryCategory([catId]);
              return meta ? (
                <Pill key={catId} accent={meta.accent}>
                  {meta.shortLabel}
                </Pill>
              ) : null;
            })}
          </div>
        </div>
      </div>

      {happening && happening.length > 0 ? (
        <div className={styles.happening}>
          <p className={styles.happeningHead}>Happening here</p>
          <ul className={styles.happeningList}>
            {happening.slice(0, HAPPENING_LIMIT).map((event) => (
              <li key={event.id}>
                <Link href={`/event/${event.id}`} className={styles.happeningItem}>
                  <span className={styles.happeningTitle}>{event.title}</span>
                  <span className={styles.happeningWhen}>
                    {isOnView(event) ? 'On view · ' : ''}
                    {formatEventDateTime(event.startTime, event.endTime, event.kind)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <Link href={`/venue/${venue.id}`} className={styles.happeningAll}>
            {happening.length > HAPPENING_LIMIT ? `See all ${happening.length} at this venue →` : 'Open venue →'}
          </Link>
        </div>
      ) : null}
    </div>
  );
}

// Live events/exhibits at this venue (on view first, then soonest), loaded
// when the card opens. Event pins at a Place are hidden behind its venue pin
// on the map, so this is the map's way into them. Skips the fetch entirely
// when live_event_count says nothing is on. null = loading or failed.
function useHappeningHere(venue: VenueRow): OffmapEvent[] | null {
  const [events, setEvents] = useState<{ venueId: number; list: OffmapEvent[] } | null>(null);
  const liveCount = venue.live_event_count ?? 0;

  useEffect(() => {
    if (liveCount === 0) return;
    let cancelled = false;
    const supabase = getBrowserSupabase();
    getDuplicateVenueIds(supabase, venue.id)
      .then((ids) => getEventsByVenueIds(supabase, ids))
      .then((rows) => {
        if (cancelled) return;
        const list = collapseSeries(rows, rowSeriesKey).map(toOffmapEvent);
        const onView = list.filter((e) => isOnView(e));
        const rest = list.filter((e) => !isOnView(e));
        setEvents({ venueId: venue.id, list: [...onView, ...rest] });
      })
      .catch(() => {
        // The strip is an extra — on failure the card just shows without it.
      });
    return () => {
      cancelled = true;
    };
  }, [venue.id, liveCount]);

  if (liveCount === 0) return [];
  return events?.venueId === venue.id ? events.list : null;
}
