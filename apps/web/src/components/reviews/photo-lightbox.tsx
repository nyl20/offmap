'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import { TrashIcon, XIcon } from '@phosphor-icons/react/ssr';

import { deletePhoto, type PhotoWithUploaderRow } from '@offmap/db';
import { formatRelativeTime } from '@offmap/shared';

import { useAuth } from '@/lib/auth-context';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { PhotoComments } from './photo-comments';
import { PhotoLikeButton } from './photo-like-button';
import { ReportButton } from './report-button';
import styles from './photo-lightbox.module.css';

type PhotoLightboxProps = {
  photo: PhotoWithUploaderRow;
  onClose: () => void;
};

// The gallery and the reviews section each hold their own copy of a page's
// photos, so a delete is broadcast to both rather than threaded back
// through whichever one opened the lightbox.
const PHOTO_DELETED_EVENT = 'offmap:photo-deleted';

export function usePhotoDeleted(onDeleted: (photoId: number) => void) {
  useEffect(() => {
    function handle(event: Event) {
      onDeleted((event as CustomEvent<number>).detail);
    }
    window.addEventListener(PHOTO_DELETED_EVENT, handle);
    return () => window.removeEventListener(PHOTO_DELETED_EVENT, handle);
  }, [onDeleted]);
}

// Richer counterpart to ImageLightbox (which stays as-is for the plain hero
// cover image, which has no uploader/likes/comments context at all) — same
// portal/backdrop/Escape-to-close shape, plus the metadata panel photo
// social features need: who posted it, how long ago, likes, comments.
export function PhotoLightbox({ photo, onClose }: PhotoLightboxProps) {
  const router = useRouter();
  const { user } = useAuth();
  const isOwner = user?.id === photo.uploaded_by_user_id;
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  async function handleDelete() {
    setDeleting(true);
    setDeleteError(null);
    try {
      await deletePhoto(getBrowserSupabase(), photo);
      window.dispatchEvent(new CustomEvent(PHOTO_DELETED_EVENT, { detail: photo.id }));
      onClose();
      // The hero's cover can be a community photo (community_image_path,
      // recomputed by a trigger on delete) — re-render the server parts.
      router.refresh();
    } catch (err) {
      console.error('failed to delete photo', err);
      setDeleteError('Could not delete this photo. Try again.');
      setDeleting(false);
    }
  }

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
            {isOwner ? (
              confirming ? (
                <span className={styles.confirm}>
                  <span>Delete this photo?</span>
                  <button type="button" className={styles.confirmYes} onClick={handleDelete} disabled={deleting}>
                    {deleting ? 'Deleting…' : 'Delete'}
                  </button>
                  <button type="button" className={styles.confirmNo} onClick={() => setConfirming(false)} disabled={deleting}>
                    Cancel
                  </button>
                </span>
              ) : (
                <button type="button" className={styles.deleteBtn} onClick={() => setConfirming(true)}>
                  <TrashIcon size={12} weight="bold" />
                  Delete
                </button>
              )
            ) : (
              <ReportButton photoId={photo.id} />
            )}
          </div>
          {deleteError ? <p className={styles.deleteError}>{deleteError}</p> : null}
          <PhotoLikeButton photoId={photo.id} initialLikeCount={photo.like_count} />
          <PhotoComments photoId={photo.id} />
        </div>
      </div>
    </div>,
    document.body
  );
}
