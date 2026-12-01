'use client';

import { useRouter } from 'next/navigation';
import { CameraPlusIcon } from '@phosphor-icons/react/ssr';

import type { ReviewTarget } from '@offmap/db';

import styles from './add-photo-button.module.css';
import { usePhotoUpload } from './use-photo-upload';

type AddPhotoButtonProps = { kind: 'venue' | 'event'; id: number; className?: string };

// Standalone "add a photo" contribution, no review required — the Google/
// Yelp "Add a photo" CTA, surfaced on the hero when a venue/event has no
// image_url/community_image_path of its own.
export function AddPhotoButton({ kind, id, className }: AddPhotoButtonProps) {
  const router = useRouter();
  const target: ReviewTarget = kind === 'venue' ? { venueId: id } : { eventId: id };
  const { inputRef, busy, progress, error, trigger, handleFilesChange } = usePhotoUpload({
    target,
    // Picks up the new community_image_path on the server-rendered hero —
    // subject to this page's `revalidate` window, same caveat noted in the
    // implementation plan's verification section.
    onUploaded: () => router.refresh(),
  });

  return (
    <div className={className}>
      <button type="button" className={styles.btn} onClick={trigger} disabled={busy}>
        <CameraPlusIcon size={16} weight="bold" />
        {progress ? `Uploading ${progress.completed}/${progress.total}…` : busy ? 'Uploading…' : 'Add a photo'}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
        multiple
        className={styles.input}
        onChange={handleFilesChange}
      />
      {error ? <p className={styles.error}>{error}</p> : null}
    </div>
  );
}
