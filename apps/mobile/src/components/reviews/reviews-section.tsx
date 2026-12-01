import {
  deleteReview,
  getPhotosForEvent,
  getReviewsForEvent,
  insertReview,
  updateReview,
  type PhotoWithUploaderRow,
  type ReviewRow,
} from '@offmap/db';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Image } from 'expo-image';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Palette } from '@/constants/theme';
import { useAuth } from '@/lib/auth-context';
import { supabase } from '@/lib/supabase';
import { pickAndCompressPhotos, uploadPickedPhotos } from '@/lib/upload-photo';
import { eventPhotosQueryKey } from './photo-rail';
import { PhotoDetailSheet } from './photo-detail-sheet';
import { ReportButton } from './report-button';
import { StarRating } from './star-rating';

const reviewsQueryKey = (eventId: number) => ['event-reviews', eventId];

type ReviewsSectionProps = { eventId: number };

// Mobile v1 is event-only — there's no venue detail screen in this app to
// attach venue reviews to (see the implementation plan). Mirrors the web
// ReviewsSection's one-form-covers-write-and-edit shape, since the
// one-review-per-user-per-target constraint means they're the same form.
export function ReviewsSection({ eventId }: ReviewsSectionProps) {
  const router = useRouter();
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const { data: reviews } = useQuery({
    queryKey: reviewsQueryKey(eventId),
    queryFn: () => (supabase ? getReviewsForEvent(supabase, eventId) : Promise.resolve([] as ReviewRow[])),
  });
  const { data: photos = [] } = useQuery({
    queryKey: eventPhotosQueryKey(eventId),
    queryFn: () => (supabase ? getPhotosForEvent(supabase, eventId) : Promise.resolve([] as PhotoWithUploaderRow[])),
  });

  const [editing, setEditing] = useState(false);
  const [draftRating, setDraftRating] = useState(5);
  const [draftBody, setDraftBody] = useState('');
  const [draftPhotos, setDraftPhotos] = useState<{ uri: string; width: number; height: number }[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detailPhoto, setDetailPhoto] = useState<PhotoWithUploaderRow | null>(null);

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
    return supabase?.storage.from('user-photos').getPublicUrl(path).data.publicUrl ?? '';
  }

  function startEditing() {
    if (!user) {
      router.push('/sign-in');
      return;
    }
    setDraftRating(ownReview?.rating ?? 5);
    setDraftBody(ownReview?.body ?? '');
    setDraftPhotos([]);
    setError(null);
    setEditing(true);
  }

  async function handleAttachPhotos() {
    const picked = await pickAndCompressPhotos();
    if (picked.length > 0) setDraftPhotos(picked);
  }

  async function handleSubmit() {
    if (!user || !supabase) return;
    setSubmitting(true);
    setError(null);
    try {
      const savedReview = ownReview
        ? await updateReview(supabase, ownReview.id, { rating: draftRating, body: draftBody || null })
        : await insertReview(supabase, { eventId, authorId: user.id, rating: draftRating, body: draftBody || null });

      if (draftPhotos.length > 0) {
        const { errors } = await uploadPickedPhotos(supabase, draftPhotos, { eventId }, user.id, savedReview.id);
        queryClient.invalidateQueries({ queryKey: eventPhotosQueryKey(eventId) });
        if (errors.length > 0) setError(errors.join(' '));
      }

      queryClient.setQueryData(reviewsQueryKey(eventId), (prev: ReviewRow[] = []) => [
        savedReview,
        ...prev.filter((r) => r.id !== savedReview.id),
      ]);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save your review.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(reviewId: number) {
    if (!supabase) return;
    try {
      await deleteReview(supabase, reviewId);
      queryClient.setQueryData(reviewsQueryKey(eventId), (prev: ReviewRow[] = []) =>
        prev.filter((r) => r.id !== reviewId)
      );
    } catch (err) {
      console.error('failed to delete review', err);
    }
  }

  const orderedReviews = [...(ownReview ? [ownReview] : []), ...otherReviews];

  return (
    <View style={styles.wrap}>
      {editing ? (
        <View style={styles.form}>
          <StarRating value={draftRating} onChange={setDraftRating} size={22} />
          <TextInput
            style={styles.input}
            placeholder="Share your experience (optional)"
            placeholderTextColor={Palette.powderBlue}
            multiline
            value={draftBody}
            onChangeText={setDraftBody}
          />
          <Pressable onPress={handleAttachPhotos}>
            <ThemedText style={styles.attachLabel}>
              {draftPhotos.length > 0
                ? `${draftPhotos.length} photo${draftPhotos.length === 1 ? '' : 's'} attached`
                : 'Attach photos (optional)'}
            </ThemedText>
          </Pressable>
          <View style={styles.formActions}>
            <Pressable onPress={() => setEditing(false)} disabled={submitting}>
              <ThemedText style={styles.cancelLabel}>Cancel</ThemedText>
            </Pressable>
            <Pressable style={styles.submitBtn} onPress={handleSubmit} disabled={submitting}>
              <ThemedText style={styles.submitLabel}>{submitting ? 'Saving…' : 'Post review'}</ThemedText>
            </Pressable>
          </View>
          {error ? <ThemedText style={styles.error}>{error}</ThemedText> : null}
        </View>
      ) : (
        <View style={styles.formActions}>
          {ownReview ? <StarRating value={ownReview.rating} /> : <ThemedText style={styles.bodyText}>Share your take</ThemedText>}
          <Pressable style={styles.submitBtn} onPress={startEditing}>
            <ThemedText style={styles.submitLabel}>{ownReview ? 'Edit your review' : 'Write a review'}</ThemedText>
          </Pressable>
        </View>
      )}

      {reviews && reviews.length === 0 ? (
        <ThemedText style={styles.bodyText}>No reviews yet — be the first to share one.</ThemedText>
      ) : (
        orderedReviews.map((review) => (
          <View key={review.id} style={styles.item}>
            <View style={styles.itemHeader}>
              <StarRating value={review.rating} />
              <ThemedText style={styles.date}>{new Date(review.created_at).toLocaleDateString()}</ThemedText>
            </View>
            {review.body ? <ThemedText style={styles.bodyText}>{review.body}</ThemedText> : null}
            {(photosByReview.get(review.id) ?? []).length > 0 ? (
              <View style={styles.photoRow}>
                {(photosByReview.get(review.id) ?? []).map((photo) => (
                  <Pressable key={photo.id} onPress={() => setDetailPhoto(photo)}>
                    <Image
                      contentFit="cover"
                      source={{ uri: publicUrlFor(photo.storage_path) }}
                      style={styles.photoThumb}
                    />
                  </Pressable>
                ))}
              </View>
            ) : null}
            <View style={styles.itemFooter}>
              {review.author_id === user?.id ? (
                <Pressable onPress={() => handleDelete(review.id)}>
                  <ThemedText style={styles.deleteLabel}>Delete</ThemedText>
                </Pressable>
              ) : (
                <ReportButton reviewId={review.id} />
              )}
            </View>
          </View>
        ))
      )}

      {detailPhoto ? <PhotoDetailSheet photo={detailPhoto} onClose={() => setDetailPhoto(null)} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: 14,
  },
  form: {
    gap: 10,
    padding: 14,
    borderRadius: 10,
    backgroundColor: Palette.glassStrong,
    borderColor: Palette.bone,
    borderWidth: 2,
  },
  input: {
    minHeight: 72,
    padding: 10,
    borderRadius: 8,
    backgroundColor: Palette.glassBlue,
    color: Palette.mintCream,
    fontSize: 14,
    textAlignVertical: 'top',
  },
  attachLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: Palette.sunflowerGold,
  },
  formActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  cancelLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: Palette.powderBlue,
  },
  submitBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: Palette.sunflowerGold,
  },
  submitLabel: {
    fontSize: 13,
    fontWeight: '800',
    color: Palette.deepNavy,
  },
  error: {
    fontSize: 12.5,
    fontWeight: '600',
    color: Palette.coral,
  },
  item: {
    gap: 6,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: Palette.bone,
  },
  itemHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  date: {
    fontSize: 12,
    color: Palette.powderBlue,
  },
  bodyText: {
    fontSize: 14,
    lineHeight: 20,
    color: Palette.powderBlue,
  },
  photoRow: {
    flexDirection: 'row',
    gap: 8,
  },
  photoThumb: {
    width: 72,
    height: 72,
    borderRadius: 8,
    backgroundColor: Palette.glassBlue,
  },
  itemFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  deleteLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: Palette.powderBlue,
  },
});
