'use client';

import { useState } from 'react';
import type { CSSProperties } from 'react';
import { useRouter } from 'next/navigation';
import { CaretLeftIcon } from '@phosphor-icons/react/ssr';

import type { CategoryAccent } from '@offmap/shared';

import { BeenButton } from '@/components/ui/been-button';
import { FavoriteButton } from '@/components/ui/favorite-button';
import { ImageLightbox } from '@/components/ui/image-lightbox';
import { SharedBySticker } from './shared-by-sticker';
import styles from './detail-hero.module.css';

type DetailHeroProps = {
  imageUrl: string | null;
  accent: CategoryAccent;
  icon: React.ReactNode;
  kind: 'event' | 'venue';
  id: number;
  aspect?: 'banner' | 'portrait' | 'landscape';
  /** Username of the community member whose submission put this on the map. */
  sharedBy?: string | null;
};

export function DetailHero({ imageUrl, accent, icon, kind, id, aspect = 'banner', sharedBy = null }: DetailHeroProps) {
  const router = useRouter();
  const [imageFailed, setImageFailed] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  // Some sources (Resident Advisor in particular) block hotlinking outright
  // — images.ra.co 403s any request without its own Referer — so a present
  // imageUrl is not a guarantee the <img> will actually load.
  const showImage = imageUrl && !imageFailed;

  return (
    <div className={`${styles.hero} ${aspect !== 'banner' ? styles[aspect] : ''}`}>
      {showImage ? (
        // Scraped image URLs span an unbounded set of source domains,
        // incompatible with next/image's remotePatterns allowlist.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={imageUrl}
          alt=""
          className={styles.clickable}
          onError={() => setImageFailed(true)}
          onClick={() => setLightboxOpen(true)}
        />
      ) : (
        <div className={styles.fallback} style={{ '--fallback-tint': `var(--color-${accent}-soft)` } as CSSProperties}>
          {icon}
        </div>
      )}
      <button
        type="button"
        className={`${styles.floatBtn} ${styles.back}`}
        aria-label="Back"
        onClick={() => router.back()}
      >
        <CaretLeftIcon weight="regular" size={17} />
      </button>
      <FavoriteButton kind={kind} id={id} className={styles.save} />
      <BeenButton kind={kind} id={id} className={styles.been} />
      {sharedBy ? <SharedBySticker username={sharedBy} className={styles.sticker} /> : null}
      {lightboxOpen && showImage ? (
        <ImageLightbox imageUrl={imageUrl} onClose={() => setLightboxOpen(false)} />
      ) : null}
    </div>
  );
}
