'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import {
  deleteReview,
  getPhotosForEvent,
  getPhotosForVenue,
  getReviewsForEvent,
  getReviewsForVenue,
  insertReview,
  updateReview,
  type PhotoWithUploaderRow,
  type ReviewRow,
  type ReviewTarget,
} from '@offmap/db';
import { MAX_PHOTOS_PER_UPLOAD } from '@offmap/shared';

import { Button } from '@/components/ui/button';
import { useAuth } from '@/lib/auth-context';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { uploadPhotos } from '@/lib/upload-photo';
import { PhotoLightbox, usePhotoDeleted } from './photo-lightbox';
import { ReportButton } from './report-button';
import { StarRating } from './star-rating';
import styles from './reviews-section.module.css';

type ReviewsSectionProps = { kind: 'venue' | 'event'; id: number };

// The one-review-per-user-per-target constraint (see the migration) means
// "write a review" and "edit your review" are the same form — this owns
// both review and photo state for the section rather than splitting into
// separately-fetching list/form components that would need to stay in sync.
export function ReviewsSection({ kind, id }: ReviewsSectionProps) {
  const { user } = useAuth();
  const pathname = usePathname();
  const [reviews, setReviews] = useState<ReviewRow[] | null>(null);
  const [photos, setPhotos] = useState<PhotoWithUploaderRow[]>([]);
  const [lightboxPhoto, setLightboxPhoto] = useState<PhotoWithUploaderRow | null>(null);
  usePhotoDeleted(useCallback((photoId: number) => setPhotos((prev) => prev.filter((p) => p.id !== photoId)), []));
  const [editing, setEditing] = useState(false);
  const [draftRating, setDraftRating] = useState(5);
  const [draftBody, setDraftBody] = useState('');
  const [draftFiles, setDraftFiles] = useState<File[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const target: ReviewTarget = kind === 'venue' ? { venueId: id } : { eventId: id };

  useEffect(() => {
    let cancelled = false;
    const supabase = getBrowserSupabase();
    Promise.all([
      kind === 'venue' ? getReviewsForVenue(supabase, id) : getReviewsForEvent(supabase, id),
      kind === 'venue' ? getPhotosForVenue(supabase, id) : getPhotosForEvent(supabase, id),
    ])
      .then(([reviewRows, photoRows]) => {
        if (cancelled) return;
        setReviews(reviewRows);
        setPhotos(photoRows);
      })
      .catch((err) => {
        console.error('failed to load reviews', err);
        if (!cancelled) setReviews([]);
      });
    return () => {
      cancelled = true;
    };
  }, [kind, id]);

  const ownReview = useMemo(() => reviews?.find((r) => r.author_id === user?.id) ?? null, [reviews, user?.id]);
  const otherReviews = useMemo(() => (reviews ?? []).filter((r) => r.id !== ownReview?.id), [reviews, ownReview?.id]);
  const photosByReview = useMemo(() => {
    const map = new Map<number, PhotoWithUploaderRow[]>();
    for (const photo of photos) {
      if (photo.review_id == null) continue;
      map.set(photo.review_id, [...(map.get(photo.review_id) ?? []), photo]);
    }
    return map;
  }, [photos]);

  function publicUrlFor(path: string): string {
    return getBrowserSupabase().storage.from('user-photos').getPublicUrl(path).data.publicUrl;
  }

  function startEditing() {
    setDraftRating(ownReview?.rating ?? 5);
    setDraftBody(ownReview?.body ?? '');
    setDraftFiles([]);
    setError(null);
    setEditing(true);
  }

  async function handleSubmit() {
    if (!user) return;
    setSubmitting(true);
    setError(null);
    try {
      const supabase = getBrowserSupabase();
      const savedReview = ownReview
        ? await updateReview(supabase, ownReview.id, { rating: draftRating, body: draftBody || null })
        : await insertReview(supabase, { ...target, authorId: user.id, rating: draftRating, body: draftBody || null });

      let newPhotos: PhotoWithUploaderRow[] = [];
      let photoErrors: string[] = [];
      if (draftFiles.length > 0) {
        const result = await uploadPhotos(supabase, draftFiles, target, user.id, savedReview.id);
        // insertPhoto doesn't select the profiles embed (the uploader is
        // always the current user) — blank username until next reload, same
        // accepted gap as feedback-detail.tsx's comment-insert flow.
        newPhotos = result.uploaded.map((photo) => ({ ...photo, profiles: { username: '' } }));
        photoErrors = result.errors;
      }

      setReviews((prev) => [savedReview, ...(prev ?? []).filter((r) => r.id !== savedReview.id)]);
      if (newPhotos.length > 0) setPhotos((prev) => [...newPhotos, ...prev]);
      if (photoErrors.length > 0) setError(photoErrors.join(' '));
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save your review.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(reviewId: number) {
    try {
      await deleteReview(getBrowserSupabase(), reviewId);
      setReviews((prev) => prev?.filter((r) => r.id !== reviewId) ?? prev);
    } catch (err) {
      console.error('failed to delete review', err);
    }
  }

  const summary =
    reviews && reviews.length > 0
      ? `${(reviews.reduce((sum, r) => sum + r.rating, 0) / reviews.length).toFixed(1)} · ${reviews.length} review${reviews.length === 1 ? '' : 's'}`
      : null;

  return (
    <div className={styles.section}>
      <div className={styles.head}>
        <h3 className={styles.title}>Reviews</h3>
        {summary ? <span className={styles.summary}>{summary}</span> : null}
      </div>

      {!user ? (
        <p className={styles.signInPrompt}>
          <Link href={`/sign-in?next=${encodeURIComponent(pathname)}`}>
            Sign in
          </Link>{' '}
          to leave a review.
        </p>
      ) : editing ? (
        <div className={styles.form}>
          <StarRating value={draftRating} onChange={setDraftRating} size={20} />
          <textarea
            className={styles.textarea}
            placeholder="Share your experience (optional)"
            value={draftBody}
            onChange={(e) => setDraftBody(e.target.value)}
          />
          <div className={styles.formFooter}>
            <label className={styles.photoInputLabel}>
              {draftFiles.length > 0
                ? `${draftFiles.length} photo${draftFiles.length === 1 ? '' : 's'} attached`
                : 'Attach photos (optional)'}
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                multiple
                className={styles.photoInput}
                onChange={(e) => setDraftFiles(Array.from(e.target.files ?? []).slice(0, MAX_PHOTOS_PER_UPLOAD))}
              />
            </label>
            <div className={styles.formActions}>
              <button type="button" className={styles.cancelBtn} onClick={() => setEditing(false)} disabled={submitting}>
                Cancel
              </button>
              <Button type="button" onClick={handleSubmit} disabled={submitting}>
                {submitting ? 'Saving…' : 'Post review'}
              </Button>
            </div>
          </div>
          {error ? <p className={styles.error}>{error}</p> : null}
        </div>
      ) : (
        <div className={styles.form}>
          {ownReview ? (
            <div className={styles.formFooter}>
              <StarRating value={ownReview.rating} />
              <Button type="button" onClick={startEditing}>
                Edit your review
              </Button>
            </div>
          ) : (
            <Button type="button" onClick={startEditing}>
              Write a review
            </Button>
          )}
        </div>
      )}

      {reviews === null ? null : reviews.length === 0 ? (
        <p className={styles.empty}>No reviews yet — be the first to share one.</p>
      ) : (
        <ul className={styles.list}>
          {[...(ownReview ? [ownReview] : []), ...otherReviews].map((review) => (
            <li key={review.id} className={styles.item}>
              <div className={styles.itemHeader}>
                <StarRating value={review.rating} />
                <span className={styles.date}>{new Date(review.created_at).toLocaleDateString()}</span>
                {review.edited_at ? <span className={styles.edited}>edited</span> : null}
              </div>
              {review.body ? <p className={styles.body}>{review.body}</p> : null}
              {(photosByReview.get(review.id) ?? []).length > 0 ? (
                <div className={styles.photos}>
                  {(photosByReview.get(review.id) ?? []).map((photo) => (
                    <button
                      key={photo.id}
                      type="button"
                      className={styles.photo}
                      onClick={() => setLightboxPhoto(photo)}
                    >
                      <Image src={publicUrlFor(photo.storage_path)} alt="" fill sizes="96px" />
                    </button>
                  ))}
                </div>
              ) : null}
              <div className={styles.itemFooter}>
                {review.author_id === user?.id ? (
                  <button type="button" className={styles.deleteBtn} onClick={() => handleDelete(review.id)}>
                    Delete
                  </button>
                ) : (
                  <ReportButton reviewId={review.id} />
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {lightboxPhoto ? <PhotoLightbox photo={lightboxPhoto} onClose={() => setLightboxPhoto(null)} /> : null}
    </div>
  );
}
