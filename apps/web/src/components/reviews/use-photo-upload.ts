'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { PhotoRow, ReviewTarget } from '@offmap/db';
import { MAX_PHOTOS_PER_UPLOAD } from '@offmap/shared';

import { useAuth } from '@/lib/auth-context';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { uploadPhotos } from '@/lib/upload-photo';

type UsePhotoUploadOptions = {
  target: ReviewTarget;
  onUploaded?: (photos: PhotoRow[]) => void;
};

export type UploadProgress = { completed: number; total: number };

// Shared standalone-photo-upload flow (sign-in redirect, hidden multi-file
// input, batch compress/prefilter/upload/insert with per-file progress,
// busy+error state) behind the surfaces that trigger it — AddPhotoButton
// (the hero CTA for a missing cover image) and PhotoGallery (the dedicated
// photo section) — which otherwise differ only in what happens after a
// batch finishes.
export function usePhotoUpload({ target, onUploaded }: UsePhotoUploadOptions) {
  const router = useRouter();
  const { user } = useAuth();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  function trigger() {
    if (!user) {
      router.push(`/sign-in?next=${encodeURIComponent(window.location.pathname)}`);
      return;
    }
    inputRef.current?.click();
  }

  async function handleFilesChange(event: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length === 0 || !user) return;

    setBusy(true);
    setError(null);
    setProgress({ completed: 0, total: Math.min(files.length, MAX_PHOTOS_PER_UPLOAD) });
    try {
      const supabase = getBrowserSupabase();
      const { uploaded, skipped, errors } = await uploadPhotos(supabase, files, target, user.id, undefined, (completed, total) =>
        setProgress({ completed, total })
      );
      if (uploaded.length > 0) onUploaded?.(uploaded);

      const messages = [...errors];
      if (skipped > 0) {
        messages.push(`Only the first ${MAX_PHOTOS_PER_UPLOAD} photos were uploaded — ${skipped} skipped.`);
      }
      if (messages.length > 0) setError(messages.join(' '));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  return { inputRef, busy, progress, error, trigger, handleFilesChange };
}
