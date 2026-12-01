'use client';

import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import Image from 'next/image';
import { XIcon } from '@phosphor-icons/react/ssr';

import type { PhotoWithUploaderRow } from '@offmap/db';
import { formatRelativeTime } from '@offmap/shared';

import { getBrowserSupabase } from '@/lib/supabase/client';
import { PhotoComments } from './photo-comments';
import { PhotoLikeButton } from './photo-like-button';
import { ReportButton } from './report-button';
import styles from './photo-lightbox.module.css';

type PhotoLightboxProps = {
  photo: PhotoWithUploaderRow;
  onClose: () => void;
};

// Richer counterpart to ImageLightbox (which stays as-is for the plain hero
// cover image, which has no uploader/likes/comments context at all) — same
// portal/backdrop/Escape-to-close shape, plus the metadata panel photo
// social features need: who posted it, how long ago, likes, comments.
export function PhotoLightbox({ photo, onClose }: PhotoLightboxProps) {
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  const imageUrl = getBrowserSupabase().storage.from('user-photos').getPublicUrl(photo.storage_path).data.publicUrl;

  return createPortal(
    <div className={styles.backdrop} onClick={onClose}>
      <div className={styles.panel} onClick={(event) => event.stopPropagation()}>
        <button type="button" className={styles.close} aria-label="Close" onClick={onClose}>
          <XIcon weight="bold" size={18} />
        </button>
        <div className={styles.imageWrap}>
          <Image src={imageUrl} alt="" fill sizes="(max-width: 640px) 100vw, 480px" />
        </div>
        <div className={styles.meta}>
          <div className={styles.metaHead}>
            <div>
              <span className={styles.uploader}>{photo.profiles.username}</span>
              <span className={styles.time}>{formatRelativeTime(photo.created_at)}</span>
            </div>
            <ReportButton photoId={photo.id} />
          </div>
          <PhotoLikeButton photoId={photo.id} initialLikeCount={photo.like_count} />
          <PhotoComments photoId={photo.id} />
        </div>
      </div>
    </div>,
    document.body
  );
}
