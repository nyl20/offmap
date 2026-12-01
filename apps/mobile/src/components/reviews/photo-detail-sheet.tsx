import {
  deletePhotoComment,
  getMyPhotoLikeIds,
  getPhotoComments,
  insertPhotoComment,
  likePhoto,
  unlikePhoto,
  type PhotoCommentWithAuthorRow,
  type PhotoWithUploaderRow,
} from '@offmap/db';
import { formatRelativeTime } from '@offmap/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { SymbolView } from 'expo-symbols';
import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Palette } from '@/constants/theme';
import { useAuth } from '@/lib/auth-context';
import { supabase } from '@/lib/supabase';
import { ReportButton } from './report-button';

type PhotoDetailSheetProps = {
  photo: PhotoWithUploaderRow;
  onClose: () => void;
};

const commentsQueryKey = (photoId: number) => ['photo-comments', photoId];
const myLikeIdsQueryKey = (userId: string | undefined) => ['my-photo-likes', userId];

// A plain Modal, not a new route — tapping a photo thumbnail (photo-rail.tsx,
// reviews-section.tsx) opens this, same "stay on the current screen" choice
// already made for review editing. Mirrors apps/mobile/src/app/feedback/
// [id].tsx's data shape (useQuery for comments/likes, direct async handlers
// for mutations) since that's the closest existing like/comment precedent.
export function PhotoDetailSheet({ photo, onClose }: PhotoDetailSheetProps) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [likeCount, setLikeCount] = useState(photo.like_count);

  const { data: comments = [] } = useQuery({
    queryKey: commentsQueryKey(photo.id),
    queryFn: () =>
      supabase ? getPhotoComments(supabase, photo.id) : Promise.resolve([] as PhotoCommentWithAuthorRow[]),
  });
  const { data: myLikeIds = [] } = useQuery({
    queryKey: myLikeIdsQueryKey(user?.id),
    queryFn: () => (supabase && user ? getMyPhotoLikeIds(supabase, user.id) : Promise.resolve([] as number[])),
    enabled: !!user,
  });
  const liked = myLikeIds.includes(photo.id);

  function publicUrlFor(path: string): string {
    return supabase?.storage.from('user-photos').getPublicUrl(path).data.publicUrl ?? '';
  }

  async function handleToggleLike() {
    if (!user || !supabase) return;
    const nowLiked = !liked;
    queryClient.setQueryData(myLikeIdsQueryKey(user.id), (prev: number[] = []) =>
      nowLiked ? [...prev, photo.id] : prev.filter((id) => id !== photo.id)
    );
    setLikeCount((c) => c + (nowLiked ? 1 : -1));
    try {
      if (nowLiked) await likePhoto(supabase, user.id, photo.id);
      else await unlikePhoto(supabase, user.id, photo.id);
    } catch (err) {
      console.error('failed to toggle photo like', err);
      queryClient.setQueryData(myLikeIdsQueryKey(user.id), (prev: number[] = []) =>
        nowLiked ? prev.filter((id) => id !== photo.id) : [...prev, photo.id]
      );
      setLikeCount((c) => c + (nowLiked ? -1 : 1));
    }
  }

  async function handleAddComment() {
    if (!user || !supabase || !draft.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await insertPhotoComment(supabase, { photoId: photo.id, authorId: user.id, body: draft.trim() });
      await queryClient.invalidateQueries({ queryKey: commentsQueryKey(photo.id) });
      setDraft('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not post your comment.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteComment(commentId: number) {
    if (!supabase) return;
    try {
      await deletePhotoComment(supabase, commentId);
      queryClient.setQueryData(commentsQueryKey(photo.id), (prev: PhotoCommentWithAuthorRow[] = []) =>
        prev.filter((c) => c.id !== commentId)
      );
    } catch (err) {
      console.error('failed to delete photo comment', err);
    }
  }

  return (
    <Modal visible animationType="slide" onRequestClose={onClose} presentationStyle="pageSheet">
      <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
        <View style={styles.header}>
          <Pressable onPress={onClose} accessibilityLabel="Close">
            <SymbolView name={{ ios: 'xmark', web: 'close' }} size={20} tintColor={Palette.mintCream} />
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <Image contentFit="cover" source={{ uri: publicUrlFor(photo.storage_path) }} style={styles.image} />

          <View style={styles.metaRow}>
            <View>
              <ThemedText style={styles.uploader}>{photo.profiles.username}</ThemedText>
              <ThemedText style={styles.time}>{formatRelativeTime(photo.created_at)}</ThemedText>
            </View>
            <ReportButton photoId={photo.id} />
          </View>

          <Pressable style={styles.likeButton} onPress={handleToggleLike}>
            <SymbolView
              name={{ ios: liked ? 'heart.fill' : 'heart', web: 'favorite' }}
              size={16}
              tintColor={liked ? Palette.coral : Palette.powderBlue}
            />
            <ThemedText style={[styles.likeLabel, liked && styles.likeLabelActive]}>
              {likeCount} like{likeCount === 1 ? '' : 's'}
            </ThemedText>
          </Pressable>

          <View style={styles.commentsSection}>
            <ThemedText style={styles.commentsTitle}>
              Comments{comments.length > 0 ? ` (${comments.length})` : ''}
            </ThemedText>

            {comments.length === 0 ? (
              <ThemedText themeColor="textSecondary" style={styles.empty}>
                No comments yet.
              </ThemedText>
            ) : (
              comments.map((comment) => (
                <View key={comment.id} style={styles.comment}>
                  <View style={styles.commentHead}>
                    <ThemedText style={styles.commentAuthor}>{comment.profiles.username}</ThemedText>
                    <ThemedText style={styles.commentTime}>{formatRelativeTime(comment.created_at)}</ThemedText>
                  </View>
                  <ThemedText style={styles.commentBody}>{comment.body}</ThemedText>
                  {comment.author_id === user?.id ? (
                    <Pressable onPress={() => handleDeleteComment(comment.id)}>
                      <ThemedText style={styles.deleteCommentLabel}>Delete</ThemedText>
                    </Pressable>
                  ) : (
                    <ReportButton photoCommentId={comment.id} />
                  )}
                </View>
              ))
            )}

            {user ? (
              <View style={styles.commentForm}>
                <TextInput
                  style={styles.commentInput}
                  placeholder="Add a comment…"
                  placeholderTextColor={Palette.powderBlue}
                  multiline
                  value={draft}
                  onChangeText={setDraft}
                />
                {error ? <ThemedText style={styles.error}>{error}</ThemedText> : null}
                <Pressable
                  style={styles.commentSubmitButton}
                  onPress={handleAddComment}
                  disabled={submitting || !draft.trim()}>
                  <ThemedText style={styles.commentSubmitLabel}>
                    {submitting ? 'Posting…' : 'Post comment'}
                  </ThemedText>
                </Pressable>
              </View>
            ) : (
              <ThemedText style={styles.signInPrompt}>Sign in to comment.</ThemedText>
            )}
          </View>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: Palette.deepNavy,
    flex: 1,
  },
  header: {
    alignItems: 'flex-end',
    paddingHorizontal: 18,
    paddingTop: 10,
  },
  content: {
    gap: 16,
    paddingBottom: 48,
  },
  image: {
    backgroundColor: Palette.glassBlue,
    height: 280,
    marginHorizontal: 18,
    borderRadius: 12,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
  },
  uploader: {
    color: Palette.mintCream,
    fontSize: 14,
    fontWeight: '700',
  },
  time: {
    color: Palette.powderBlue,
    fontSize: 12,
  },
  likeButton: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginHorizontal: 18,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: Palette.bone,
    backgroundColor: Palette.glassStrong,
  },
  likeLabel: {
    color: Palette.powderBlue,
    fontSize: 13,
    fontWeight: '700',
  },
  likeLabelActive: {
    color: Palette.coral,
  },
  commentsSection: {
    gap: 12,
    paddingHorizontal: 18,
    paddingTop: 16,
    borderTopWidth: 1,
    borderTopColor: Palette.bone,
  },
  commentsTitle: {
    color: Palette.mintCream,
    fontSize: 16,
    fontWeight: '800',
  },
  empty: {
    fontSize: 13,
  },
  comment: {
    gap: 3,
    paddingBottom: 10,
  },
  commentHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  commentAuthor: {
    color: Palette.mintCream,
    fontSize: 13,
    fontWeight: '700',
  },
  commentTime: {
    color: Palette.powderBlue,
    fontSize: 11,
  },
  commentBody: {
    color: Palette.powderBlue,
    fontSize: 14,
    lineHeight: 19,
  },
  deleteCommentLabel: {
    color: Palette.powderBlue,
    fontSize: 11,
    fontWeight: '700',
  },
  commentForm: {
    gap: 8,
    marginTop: 4,
  },
  commentInput: {
    backgroundColor: Palette.glassStrong,
    borderColor: Palette.bone,
    borderRadius: 10,
    borderWidth: 1,
    color: Palette.mintCream,
    fontSize: 14,
    minHeight: 60,
    padding: 10,
    textAlignVertical: 'top',
  },
  commentSubmitButton: {
    alignItems: 'center',
    alignSelf: 'flex-end',
    backgroundColor: Palette.sunflowerGold,
    borderRadius: 999,
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 9,
  },
  commentSubmitLabel: {
    color: Palette.deepNavy,
    fontSize: 13,
    fontWeight: '800',
  },
  signInPrompt: {
    color: Palette.powderBlue,
    fontSize: 13,
    fontWeight: '700',
  },
  error: {
    color: Palette.coral,
    fontSize: 12,
    fontWeight: '600',
  },
});
