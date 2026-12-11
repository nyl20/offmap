'use client';

import { useState } from 'react';
import type { CSSProperties } from 'react';
import Link from 'next/link';
import { MapPinIcon } from '@phosphor-icons/react/ssr';

import { formatEventDateTime, type OffmapEvent } from '@offmap/shared';

import { CategoryIcon } from '@/lib/icons';
import { BeenButton } from '@/components/ui/been-button';
import { FavoriteButton } from '@/components/ui/favorite-button';
import styles from './past-event-row.module.css';

type PastEventRowProps = {
  event: OffmapEvent;
  been: boolean;
  onFavoriteChange: (saved: boolean) => void;
};

// A saved event that's over. Asks "did you make it?" — planting the flag
// stamps it WENT, which also counts toward the profile's explorer level.
export function PastEventRow({ event, been, onFavoriteChange }: PastEventRowProps) {
  const [imageFailed, setImageFailed] = useState(false);
  const accent = event.category?.accent ?? 'mint';
  const showImage = event.imageUrl && !imageFailed;

  return (
    <li className={`${styles.row} ${been ? styles.went : ''}`}>
      <Link href={`/event/${event.id}`} className={styles.main}>
        <span className={styles.thumb}>
          {showImage ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={event.imageUrl!} alt="" loading="lazy" onError={() => setImageFailed(true)} />
          ) : (
            <span className={styles.fallback} style={{ '--fallback-tint': `var(--color-${accent}-soft)` } as CSSProperties}>
              {event.category ? <CategoryIcon category={event.category.id} size={22} /> : <MapPinIcon weight="duotone" size={22} />}
            </span>
          )}
        </span>
        <span className={styles.copy}>
          <span className={styles.title}>{event.title}</span>
          <span className={styles.meta}>
            {formatEventDateTime(event.startTime, event.endTime, event.kind)} · {event.venue.name}
          </span>
        </span>
      </Link>
      <div className={styles.side}>
        {been ? (
          <span className={styles.stamp}>Went</span>
        ) : (
          <span className={styles.prompt}>Did you make it?</span>
        )}
        <BeenButton kind="event" id={event.id} className={styles.inlineButton} />
        <FavoriteButton kind="event" id={event.id} onChange={onFavoriteChange} className={styles.inlineButton} />
      </div>
    </li>
  );
}
