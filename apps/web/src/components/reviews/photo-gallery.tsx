'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { CameraPlusIcon, CaretLeftIcon, CaretRightIcon } from '@phosphor-icons/react/ssr';

import { getPhotosForEvent, getPhotosForVenue, type PhotoWithUploaderRow, type ReviewTarget } from '@offmap/db';

import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Pill } from '@/components/ui/pill';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { PhotoLightbox, usePhotoDeleted } from './photo-lightbox';
import styles from './photo-gallery.module.css';
import { usePhotoUpload } from './use-photo-upload';

type PhotoGalleryProps = { kind: 'venue' | 'event'; id: number; name: string };

const SCROLL_STEP_PX = 320;

// Every community photo for this venue/event lands here — standalone "add a
// photo" contributions AND review-attached ones alike (see
// ReviewsSection's own inline thumbnails for the latter in context) — same
// funnel-everything-into-one-gallery shape as Yelp/Google's photo tab,
// regardless of whether a photo came with a written review.
export function PhotoGallery({ kind, id, name }: PhotoGalleryProps) {
  const [photos, setPhotos] = useState<PhotoWithUploaderRow[] | null>(null);
  const [lightboxPhoto, setLightboxPhoto] = useState<PhotoWithUploaderRow | null>(null);
  usePhotoDeleted(useCallback((photoId: number) => setPhotos((prev) => prev?.filter((p) => p.id !== photoId) ?? prev), []));
  const railRef = useRef<HTMLDivElement>(null);
  const target: ReviewTarget = kind === 'venue' ? { venueId: id } : { eventId: id };

  useEffect(() => {
    let cancelled = false;
    const supabase = getBrowserSupabase();
    const fetchPhotos = kind === 'venue' ? getPhotosForVenue(supabase, id) : getPhotosForEvent(supabase, id);
    fetchPhotos
      .then((rows) => {
        if (!cancelled) setPhotos(rows);
      })
      .catch((err) => {
        console.error('failed to load photos', err);
        if (!cancelled) setPhotos([]);
      });
    return () => {
      cancelled = true;
    };
  }, [kind, id]);

  const { inputRef, busy, progress, error, trigger, handleFilesChange } = usePhotoUpload({
    target,
    // insertPhoto doesn't select the profiles embed (the uploader is always
    // the current user, so there's nothing to look up) — blank username
    // until the next full reload, same accepted gap as feedback-detail.tsx's
    // comment-insert flow.
    onUploaded: (newPhotos) =>
      setPhotos((prev) => [...newPhotos.map((photo) => ({ ...photo, profiles: { username: '' } })), ...(prev ?? [])]),
  });

  function publicUrlFor(path: string): string {
    return getBrowserSupabase().storage.from('user-photos').getPublicUrl(path).data.publicUrl;
  }

  function scrollRail(direction: 1 | -1) {
    railRef.current?.scrollBy({ left: direction * SCROLL_STEP_PX, behavior: 'smooth' });
  }

  if (photos === null) return null;

  return (
    <div className={styles.section}>
      <div className={styles.head}>
        <div className={styles.headLeft}>
          <h3 className={styles.title}>Photo Gallery</h3>
          {photos.length > 0 ? (
            <Pill>
              {photos.length} photo{photos.length === 1 ? '' : 's'}
            </Pill>
          ) : null}
        </div>
        {photos.length > 0 ? (
          <div className={styles.headRight}>
            <button type="button" className={styles.uploadBtn} onClick={trigger} disabled={busy}>
              <CameraPlusIcon size={14} weight="bold" />
              {progress ? `Uploading ${progress.completed}/${progress.total}…` : busy ? 'Uploading…' : 'Upload photos'}
            </button>
            <button type="button" className={styles.arrowBtn} aria-label="Scroll left" onClick={() => scrollRail(-1)}>
              <CaretLeftIcon size={14} weight="bold" />
            </button>
            <button type="button" className={styles.arrowBtn} aria-label="Scroll right" onClick={() => scrollRail(1)}>
              <CaretRightIcon size={14} weight="bold" />
            </button>
          </div>
        ) : null}
      </div>

      {photos.length === 0 ? (
        <div className={styles.emptyCard}>
          <EmptyState
            icon={<CameraPlusIcon weight="duotone" size={32} />}
            title="No photos yet"
            subtitle={`Capture the energy from ${name} and show the community what it's like.`}
          />
          <Button type="button" onClick={trigger} disabled={busy}>
            {progress ? `Uploading ${progress.completed}/${progress.total}…` : busy ? 'Uploading…' : 'Be the first to share a pic'}
          </Button>
        </div>
      ) : (
        <div className={styles.rail} ref={railRef}>
          {photos.map((photo) => (
            <button key={photo.id} type="button" className={styles.photo} onClick={() => setLightboxPhoto(photo)}>
              <Image src={publicUrlFor(photo.storage_path)} alt="" fill sizes="220px" />
            </button>
          ))}
        </div>
      )}

      {error ? <p className={styles.error}>{error}</p> : null}

      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
        multiple
        className={styles.hiddenInput}
        onChange={handleFilesChange}
      />

      {lightboxPhoto ? <PhotoLightbox photo={lightboxPhoto} onClose={() => setLightboxPhoto(null)} /> : null}
    </div>
  );
}
