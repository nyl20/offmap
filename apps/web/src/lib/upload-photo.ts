'use client';

import imageCompression from 'browser-image-compression';
import type { SupabaseClient } from '@supabase/supabase-js';
import { insertPhoto, type PhotoRow, type ReviewTarget } from '@offmap/db';
import { MAX_PHOTOS_PER_UPLOAD, prefilterPhoto } from '@offmap/shared';

const BUCKET = 'user-photos';

const HEIC_MIME_TYPES = new Set(['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence']);

// Browsers are inconsistent about reporting a HEIC file's mime type from
// <input type="file"> — Safari sometimes gets it right, Chrome/Firefox
// often report '' or a generic type for a format their OS doesn't
// recognize — so the extension is checked as a fallback, not just file.type.
function isHeic(file: File): boolean {
  return HEIC_MIME_TYPES.has(file.type.toLowerCase()) || /\.hei[cf]$/i.test(file.name);
}

// Converts via a lazily-loaded wasm HEIC decoder (dynamic import, so its
// ~500KB+ payload is only ever fetched by someone actually uploading a HEIC
// file). This has to run BEFORE browser-image-compression's resize step:
// most non-Safari browsers can't decode HEIC into a <canvas> at all, which
// is what that step depends on — so HEIC files need to become a plain JPEG
// File first, same "normalize to JPEG before anything else touches it"
// approach the mobile upload path already takes for every source format.
async function convertHeicToJpeg(file: File): Promise<File> {
  const heic2any = (await import('heic2any')).default;
  const result = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.9 });
  const blob = Array.isArray(result) ? result[0] : result;
  return new File([blob], file.name.replace(/\.hei[cf]$/i, '.jpg'), { type: 'image/jpeg' });
}

function readImageDimensions(file: Blob): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not read this image.'));
    };
    img.src = url;
  });
}

function extensionFor(mimeType: string): string {
  if (mimeType === 'image/png') return 'png';
  if (mimeType === 'image/webp') return 'webp';
  return 'jpg';
}

// Resizes/compresses client-side, runs the cheap pre-filter, then uploads
// straight to Storage and inserts the venue_event_photos row — no backend
// in between (see packages/db/src/queries.ts's reviews/photos section for
// why: this follows the same direct-client-write-gated-by-RLS pattern as
// every other user-facing write in this app).
export async function uploadPhoto(
  supabase: SupabaseClient,
  file: File,
  target: ReviewTarget,
  uploadedByUserId: string,
  reviewId?: number
): Promise<PhotoRow> {
  let sourceFile = file;
  if (isHeic(file)) {
    try {
      sourceFile = await convertHeicToJpeg(file);
    } catch {
      throw new Error('Could not convert this HEIC photo — try a JPEG or PNG instead.');
    }
  }

  const compressed = await imageCompression(sourceFile, {
    maxWidthOrHeight: 1600,
    maxSizeMB: 2,
    fileType: 'image/jpeg',
  });
  const { width, height } = await readImageDimensions(compressed);

  const prefilter = prefilterPhoto({ mimeType: compressed.type, sizeBytes: compressed.size, width, height });
  if (!prefilter.ok) throw new Error(prefilter.reason);

  const kind = 'venueId' in target ? 'venue' : 'event';
  const entityId = 'venueId' in target ? target.venueId : target.eventId;
  const storagePath = `${kind}/${entityId}/${uploadedByUserId}/${crypto.randomUUID()}.${extensionFor(compressed.type)}`;

  const { error: uploadError } = await supabase.storage.from(BUCKET).upload(storagePath, compressed, {
    contentType: compressed.type,
  });
  if (uploadError) throw new Error(`Photo upload failed: ${uploadError.message}`);

  return insertPhoto(supabase, {
    ...target,
    uploadedByUserId,
    storagePath,
    reviewId,
    width,
    height,
  });
}

export type UploadPhotosResult = {
  uploaded: PhotoRow[];
  skipped: number;
  errors: string[];
};

// Sequential, not Promise.all — bounding concurrency matters here: each
// file can already involve a wasm HEIC decode plus a canvas resize, and
// running MAX_PHOTOS_PER_UPLOAD of those at once would spike memory/CPU for
// no real speed win on a mobile browser. One bad file doesn't abort the
// batch — its error is collected and the rest still upload.
export async function uploadPhotos(
  supabase: SupabaseClient,
  files: File[],
  target: ReviewTarget,
  uploadedByUserId: string,
  reviewId?: number,
  onProgress?: (completed: number, total: number) => void
): Promise<UploadPhotosResult> {
  const capped = files.slice(0, MAX_PHOTOS_PER_UPLOAD);
  const skipped = files.length - capped.length;
  const uploaded: PhotoRow[] = [];
  const errors: string[] = [];

  for (let i = 0; i < capped.length; i++) {
    try {
      uploaded.push(await uploadPhoto(supabase, capped[i], target, uploadedByUserId, reviewId));
    } catch (err) {
      errors.push(err instanceof Error ? err.message : 'Could not upload one of the photos.');
    }
    onProgress?.(i + 1, capped.length);
  }

  return { uploaded, skipped, errors };
}

// Community submissions store their (at most one) image as a bare storage
// path on community_submissions.image_storage_path, same shape as
// uploadFeedbackPhoto below (and for the same reason: no venue/event id
// exists yet to key a venue_event_photos row off of — see
// supabase/migrations_archive/20261202010000_add_community_submission_photo.sql).
export async function uploadSubmissionPhoto(
  supabase: SupabaseClient,
  file: File,
  submissionId: number,
  submittedByUserId: string
): Promise<string> {
  let sourceFile = file;
  if (isHeic(file)) {
    try {
      sourceFile = await convertHeicToJpeg(file);
    } catch {
      throw new Error('Could not convert this HEIC photo — try a JPEG or PNG instead.');
    }
  }

  const compressed = await imageCompression(sourceFile, {
    maxWidthOrHeight: 1600,
    maxSizeMB: 2,
    fileType: 'image/jpeg',
  });
  const { width, height } = await readImageDimensions(compressed);

  const prefilter = prefilterPhoto({ mimeType: compressed.type, sizeBytes: compressed.size, width, height });
  if (!prefilter.ok) throw new Error(prefilter.reason);

  const storagePath = `submission/${submissionId}/${submittedByUserId}/${crypto.randomUUID()}.${extensionFor(compressed.type)}`;

  const { error: uploadError } = await supabase.storage.from(BUCKET).upload(storagePath, compressed, {
    contentType: compressed.type,
  });
  if (uploadError) throw new Error(`Photo upload failed: ${uploadError.message}`);

  return storagePath;
}

// Feedback posts store their (at most one) image as a bare storage path on
// feedback_posts.image_path, not a venue_event_photos row — so this returns
// the path itself rather than calling insertPhoto. See
// supabase/migrations_archive/20261201020000_add_feedback_board.sql.
export async function uploadFeedbackPhoto(
  supabase: SupabaseClient,
  file: File,
  postId: number,
  authorId: string
): Promise<string> {
  let sourceFile = file;
  if (isHeic(file)) {
    try {
      sourceFile = await convertHeicToJpeg(file);
    } catch {
      throw new Error('Could not convert this HEIC photo — try a JPEG or PNG instead.');
    }
  }

  const compressed = await imageCompression(sourceFile, {
    maxWidthOrHeight: 1600,
    maxSizeMB: 2,
    fileType: 'image/jpeg',
  });
  const { width, height } = await readImageDimensions(compressed);

  const prefilter = prefilterPhoto({ mimeType: compressed.type, sizeBytes: compressed.size, width, height });
  if (!prefilter.ok) throw new Error(prefilter.reason);

  const storagePath = `feedback/${postId}/${authorId}/${crypto.randomUUID()}.${extensionFor(compressed.type)}`;

  const { error: uploadError } = await supabase.storage.from(BUCKET).upload(storagePath, compressed, {
    contentType: compressed.type,
  });
  if (uploadError) throw new Error(`Photo upload failed: ${uploadError.message}`);

  return storagePath;
}

// Organizer avatar/banner ('organizer') and event flyer ('organizer-event')
// images. Path is {folder}/{userId}/{userId}/{uuid}.ext — segment 3 is the
// uploader, which is what the user-photos bucket's write policy checks. The
// API route re-checks the organizer-event prefix before saving the path.
export async function uploadOrganizerImage(
  supabase: SupabaseClient,
  file: File,
  userId: string,
  folder: 'organizer' | 'organizer-event',
  maxWidthOrHeight = 1600
): Promise<string> {
  let sourceFile = file;
  if (isHeic(file)) {
    try {
      sourceFile = await convertHeicToJpeg(file);
    } catch {
      throw new Error('Could not convert this HEIC photo — try a JPEG or PNG instead.');
    }
  }

  const compressed = await imageCompression(sourceFile, { maxWidthOrHeight, maxSizeMB: 2, fileType: 'image/jpeg' });
  const { width, height } = await readImageDimensions(compressed);
  const prefilter = prefilterPhoto({ mimeType: compressed.type, sizeBytes: compressed.size, width, height });
  if (!prefilter.ok) throw new Error(prefilter.reason);

  const storagePath = `${folder}/${userId}/${userId}/${crypto.randomUUID()}.${extensionFor(compressed.type)}`;
  const { error } = await supabase.storage.from(BUCKET).upload(storagePath, compressed, { contentType: compressed.type });
  if (error) throw new Error(`Image upload failed: ${error.message}`);
  return storagePath;
}
