import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import type { SupabaseClient } from '@supabase/supabase-js';
import { insertPhoto, type PhotoRow, type ReviewTarget } from '@offmap/db';
import { MAX_PHOTOS_PER_UPLOAD, prefilterPhoto } from '@offmap/shared';

// expo-image-manipulator's old manipulateAsync(uri, actions, saveOptions)
// function is deprecated in this SDK in favor of the chainable
// ImageManipulator.manipulate(uri).resize(...).renderAsync() context API —
// see AGENTS.md's warning to check the SDK 56 docs before writing this kind
// of code; the old one-shot form would still run but is on its way out.
const MAX_DIMENSION_PX = 1600;
const JPEG_QUALITY = 0.8;

export async function pickAndCompressPhoto(): Promise<{ uri: string; width: number; height: number } | null> {
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) return null;

  const result = await ImagePicker.launchImageLibraryAsync({
    // MediaTypeOptions is deprecated in this SDK — mediaTypes now takes a
    // MediaType[] instead.
    mediaTypes: ['images'],
    quality: 1,
  });
  if (result.canceled || result.assets.length === 0) return null;

  const asset = result.assets[0];
  const longestEdge = Math.max(asset.width, asset.height);
  const scale = longestEdge > MAX_DIMENSION_PX ? MAX_DIMENSION_PX / longestEdge : 1;

  const context = ImageManipulator.manipulate(asset.uri);
  if (scale < 1) {
    context.resize({ width: Math.round(asset.width * scale) });
  }
  const rendered = await context.renderAsync();
  const saved = await rendered.saveAsync({ compress: JPEG_QUALITY, format: SaveFormat.JPEG });

  return { uri: saved.uri, width: saved.width, height: saved.height };
}

// Multi-select counterpart to pickAndCompressPhoto above — kept as a
// separate function rather than folding selection count into that one
// since apps/mobile/src/app/feedback/new.tsx depends on the singular
// version's single-or-null return shape for its "at most one image" case.
// selectionLimit both caps the OS picker's own UI (so a user can't select
// 50 and get surprised later) and MAX_PHOTOS_PER_UPLOAD stays the single
// source of truth shared with the web upload path.
export async function pickAndCompressPhotos(
  limit: number = MAX_PHOTOS_PER_UPLOAD
): Promise<{ uri: string; width: number; height: number }[]> {
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) return [];

  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    quality: 1,
    allowsMultipleSelection: limit > 1,
    selectionLimit: limit,
  });
  if (result.canceled || result.assets.length === 0) return [];

  const compressed: { uri: string; width: number; height: number }[] = [];
  for (const asset of result.assets) {
    const longestEdge = Math.max(asset.width, asset.height);
    const scale = longestEdge > MAX_DIMENSION_PX ? MAX_DIMENSION_PX / longestEdge : 1;

    const context = ImageManipulator.manipulate(asset.uri);
    if (scale < 1) {
      context.resize({ width: Math.round(asset.width * scale) });
    }
    const rendered = await context.renderAsync();
    const saved = await rendered.saveAsync({ compress: JPEG_QUALITY, format: SaveFormat.JPEG });
    compressed.push({ uri: saved.uri, width: saved.width, height: saved.height });
  }

  return compressed;
}

// Every mobile upload is normalized to JPEG by pickAndCompressPhoto above,
// so there's no mime-type branching here the way the web upload path needs
// (browser-image-compression also defaults to JPEG output, for the same
// reason — see apps/web/src/lib/upload-photo.ts).
export async function uploadPickedPhoto(
  supabase: SupabaseClient,
  picked: { uri: string; width: number; height: number },
  target: ReviewTarget,
  uploadedByUserId: string,
  reviewId?: number
): Promise<PhotoRow> {
  const blob = await (await fetch(picked.uri)).blob();

  const prefilter = prefilterPhoto({
    mimeType: 'image/jpeg',
    sizeBytes: blob.size,
    width: picked.width,
    height: picked.height,
  });
  if (!prefilter.ok) throw new Error(prefilter.reason);

  const kind = 'venueId' in target ? 'venue' : 'event';
  const entityId = 'venueId' in target ? target.venueId : target.eventId;
  // No crypto.randomUUID() in the Hermes/React Native runtime (unlike the
  // web upload path) and no expo-crypto dependency exists in this app to
  // provide one — this filename only needs to be unique, not
  // cryptographically unpredictable, since Storage RLS (not filename
  // secrecy) is what gates access to it.
  const uniqueId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const storagePath = `${kind}/${entityId}/${uploadedByUserId}/${uniqueId}.jpg`;

  const { error: uploadError } = await supabase.storage.from('user-photos').upload(storagePath, blob, {
    contentType: 'image/jpeg',
  });
  if (uploadError) throw new Error(`Photo upload failed: ${uploadError.message}`);

  return insertPhoto(supabase, {
    ...target,
    uploadedByUserId,
    storagePath,
    reviewId,
    width: picked.width,
    height: picked.height,
  });
}

export type UploadPickedPhotosResult = { uploaded: PhotoRow[]; errors: string[] };

// Sequential, not Promise.all — same reasoning as the web uploadPhotos:
// bounds memory/CPU instead of firing every file's fetch+upload+insert at
// once, and one bad photo doesn't abort the rest of the batch.
export async function uploadPickedPhotos(
  supabase: SupabaseClient,
  picked: { uri: string; width: number; height: number }[],
  target: ReviewTarget,
  uploadedByUserId: string,
  reviewId?: number
): Promise<UploadPickedPhotosResult> {
  const uploaded: PhotoRow[] = [];
  const errors: string[] = [];

  for (const item of picked) {
    try {
      uploaded.push(await uploadPickedPhoto(supabase, item, target, uploadedByUserId, reviewId));
    } catch (err) {
      errors.push(err instanceof Error ? err.message : 'Could not upload one of the photos.');
    }
  }

  return { uploaded, errors };
}

// Community submissions store their (at most one) image as a bare storage
// path on community_submissions.image_storage_path, same shape as
// uploadFeedbackPhoto below (and for the same reason: no venue/event id
// exists yet to key a venue_event_photos row off of — see
// supabase/migrations_archive/20261202010000_add_community_submission_photo.sql).
export async function uploadSubmissionPhoto(
  supabase: SupabaseClient,
  picked: { uri: string; width: number; height: number },
  submissionId: number,
  submittedByUserId: string
): Promise<string> {
  const blob = await (await fetch(picked.uri)).blob();

  const prefilter = prefilterPhoto({
    mimeType: 'image/jpeg',
    sizeBytes: blob.size,
    width: picked.width,
    height: picked.height,
  });
  if (!prefilter.ok) throw new Error(prefilter.reason);

  const uniqueId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const storagePath = `submission/${submissionId}/${submittedByUserId}/${uniqueId}.jpg`;

  const { error: uploadError } = await supabase.storage.from('user-photos').upload(storagePath, blob, {
    contentType: 'image/jpeg',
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
  picked: { uri: string; width: number; height: number },
  postId: number,
  authorId: string
): Promise<string> {
  const blob = await (await fetch(picked.uri)).blob();

  const prefilter = prefilterPhoto({
    mimeType: 'image/jpeg',
    sizeBytes: blob.size,
    width: picked.width,
    height: picked.height,
  });
  if (!prefilter.ok) throw new Error(prefilter.reason);

  const uniqueId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const storagePath = `feedback/${postId}/${authorId}/${uniqueId}.jpg`;

  const { error: uploadError } = await supabase.storage.from('user-photos').upload(storagePath, blob, {
    contentType: 'image/jpeg',
  });
  if (uploadError) throw new Error(`Photo upload failed: ${uploadError.message}`);

  return storagePath;
}
