'use client';

import { useState } from 'react';
import type { CSSProperties } from 'react';
import Link from 'next/link';
import { MapPinIcon } from '@phosphor-icons/react/ssr';

import type { VenueRow } from '@offmap/db';
import { resolveDisplayImageUrl, venuePrimaryCategory } from '@offmap/shared';

import { CategoryIcon } from '@/lib/icons';
import { BeenButton } from '@/components/ui/been-button';
import { FavoriteButton } from '@/components/ui/favorite-button';
import styles from '@/components/ui/media-card.module.css';

type PlaceCardProps = {
  venue: VenueRow;
  onFavoriteChange?: (saved: boolean) => void;
};

export function PlaceCard({ venue, onFavoriteChange }: PlaceCardProps) {
  const category = venuePrimaryCategory(venue);
  const accent = category?.accent ?? 'lavender';
  const [imageFailed, setImageFailed] = useState(false);
  // Falls back to a community-uploaded photo (packages/db's
  // community_image_path) when this venue has no scraped image_url of its
  // own. Some sources block hotlinking outright (images.ra.co 403s without
  // its own Referer) — a present image is not a guarantee the <img> loads.
  const displayImageUrl = resolveDisplayImageUrl(venue, process.env.NEXT_PUBLIC_SUPABASE_URL ?? '');
  const showImage = displayImageUrl && !imageFailed;

  return (
    <div className={styles.card} data-tour="card">
      <Link href={`/venue/${venue.id}`} className={styles.cardLink}>
        <div className={styles.art}>
          {showImage ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={displayImageUrl!} alt="" loading="lazy" onError={() => setImageFailed(true)} />
          ) : (
            <div className={styles.fallback} style={{ '--fallback-tint': `var(--color-${accent}-soft)` } as CSSProperties}>
              {category ? <CategoryIcon category={category.id} size={36} /> : <MapPinIcon weight="duotone" size={36} />}
            </div>
          )}
          <span className={styles.badge}>{category?.shortLabel ?? 'Spot'}</span>
        </div>
        <p className={styles.title}>{venue.name}</p>
        <span className={styles.meta}>
          {venue.neighborhood ?? venue.address}
          {venue.live_event_count > 0 ? (
            <span className={styles.happeningCount}> · {venue.live_event_count} happening</span>
          ) : null}
        </span>
      </Link>
      <FavoriteButton kind="venue" id={venue.id} onChange={onFavoriteChange} />
      <BeenButton kind="venue" id={venue.id} />
    </div>
  );
}
