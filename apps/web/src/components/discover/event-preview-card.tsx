'use client';

import { useState } from 'react';
import type { CSSProperties } from 'react';
import { CalendarBlankIcon, MapPinIcon, RepeatIcon, XIcon } from '@phosphor-icons/react/ssr';

import { formatEventDateTime, primaryCategory } from '@offmap/shared';

import { CategoryIcon } from '@/lib/icons';
import cardStyles from './point-preview-card.module.css';
import styles from './event-preview-card.module.css';

/** What an event pin's hover card shows — built from the already-loaded
 * nearby event row and its venue (discover-experience.tsx), so hovering never
 * fetches. */
export type EventPinPreview = {
  title: string;
  startTime: string;
  endTime: string | null;
  kind: 'event' | 'exhibition';
  imageUrl: string | null;
  categories: string[];
  isFree: boolean;
  venueName: string | null;
  /** Neighborhood, else street address. */
  area: string | null;
  /** Repeating listing pattern ("Daily · through Jan 4"), if any. */
  repeats?: string | null;
};

type EventPreviewCardProps = {
  event: EventPinPreview;
  onDismiss: () => void;
  onOpen: () => void;
};

// The event-pin counterpart to PointPreviewCard: same frame, size and hover
// behavior (it reuses that card's styles), but one face — the event page
// itself is one click away, so there's no flip side.
export function EventPreviewCard({ event, onDismiss, onOpen }: EventPreviewCardProps) {
  const [imageFailed, setImageFailed] = useState(false);
  const category = primaryCategory(event.categories);
  const accent = category?.accent ?? 'lavender';
  const showImage = event.imageUrl && !imageFailed;
  const badge = event.kind === 'exhibition' ? 'Exhibition' : (category?.shortLabel ?? 'Event');
  const when = formatEventDateTime(event.startTime, event.endTime, event.kind);
  const where = [event.venueName, event.area].filter(Boolean).join(' · ');

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpen();
    }
  }

  return (
    <div className={cardStyles.cardOuter}>
      <button type="button" className={`${cardStyles.iconBtn} ${cardStyles.close}`} aria-label="Close" onClick={onDismiss}>
        <XIcon weight="bold" size={13} />
      </button>
      <div className={cardStyles.cardInner}>
        <div className={cardStyles.face} onClick={onOpen} role="button" tabIndex={0} onKeyDown={handleKeyDown}>
          <div className={cardStyles.art}>
            {showImage ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={event.imageUrl!} alt="" onError={() => setImageFailed(true)} />
            ) : (
              <div className={cardStyles.fallback} style={{ '--fallback-tint': `var(--color-${accent}-soft)` } as CSSProperties}>
                {category ? <CategoryIcon category={category.id} size={30} /> : <CalendarBlankIcon weight="duotone" size={30} />}
              </div>
            )}
            <span className={cardStyles.badge}>{badge}</span>
          </div>
          <p className={`${cardStyles.title} ${styles.title}`}>{event.title}</p>
          <span className={styles.when}>
            {when}
            {event.isFree ? <span className={styles.free}> · Free</span> : null}
          </span>
          {event.repeats ? (
            <span className={styles.repeats}>
              <RepeatIcon weight="bold" size={11} aria-hidden />
              <span className={styles.truncate}>{event.repeats}</span>
            </span>
          ) : null}
          {where ? (
            <span className={styles.where}>
              <MapPinIcon weight="fill" size={11} />
              <span className={styles.truncate}>{where}</span>
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
