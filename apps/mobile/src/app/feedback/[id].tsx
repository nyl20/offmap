import {
  deleteFeedbackComment,
  deleteFeedbackPost,
  getFeedbackComments,
  getFeedbackPostById,
  getMyFeedbackVoteIds,
  type FeedbackCommentWithAuthorRow,
  type FeedbackPostWithAuthorRow,
} from '@offmap/db';
import { feedbackByline } from '@offmap/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { KindIcon } from '@/components/feedback/kind-icon';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Palette } from '@/constants/theme';
import { castFeedbackVote, retractFeedbackVote, submitFeedbackComment } from '@/data/feedback';
import { useAuth } from '@/lib/auth-context';
import { supabase } from '@/lib/supabase';

const postQueryKey = (id: number) => ['feedback-post', id];
const commentsQueryKey = (id: number) => ['feedback-comments', id];
const myVoteIdsQueryKey = (userId: string | undefined) => ['my-feedback-votes', userId];

export default function FeedbackDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const postId = Number(id);
  const router = useRouter();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [draftComment, setDraftComment] = useState('');
  const [submittingComment, setSubmittingComment] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);

  const { data: post } = useQuery({
    queryKey: postQueryKey(postId),
    queryFn: () => (supabase ? getFeedbackPostById(supabase, postId) : Promise.resolve(null)),
  });
  const { data: comments = [] } = useQuery({
    queryKey: commentsQueryKey(postId),
    queryFn: () => (supabase ? getFeedbackComments(supabase, postId) : Promise.resolve([] as FeedbackCommentWithAuthorRow[])),
  });
  const { data: myVoteIds = [] } = useQuery({
    queryKey: myVoteIdsQueryKey(user?.id),
    queryFn: () => (supabase && user ? getMyFeedbackVoteIds(supabase, user.id) : Promise.resolve([] as number[])),
    enabled: !!user,
  });
  const upvoted = myVoteIds.includes(postId);

  const voteMutation = useMutation({
    mutationFn: async () => {
      if (!user) throw new Error('Not signed in');
      if (upvoted) await retractFeedbackVote(user.id, postId);
      else await castFeedbackVote(user.id, postId);
    },
    onSuccess: () => {
      queryClient.setQueryData(myVoteIdsQueryKey(user?.id), (prev: number[] = []) =>
        upvoted ? prev.filter((pid) => pid !== postId) : [...prev, postId]
      );
      queryClient.setQueryData(postQueryKey(postId), (prev: FeedbackPostWithAuthorRow | null | undefined) =>
        prev ? { ...prev, upvote_count: prev.upvote_count + (upvoted ? -1 : 1) } : prev
      );
    },
  });

  const deletePostMutation = useMutation({
    mutationFn: () => {
      if (!supabase) throw new Error('Supabase is not configured.');
      return deleteFeedbackPost(supabase, postId);
    },
    onSuccess: () => router.back(),
  });

  function handleToggleVote() {
    if (!user) {
      router.push('/sign-in');
      return;
    }
    voteMutation.mutate();
  }

  async function handleAddComment() {
    if (!user) {
      router.push('/sign-in');
      return;
    }
    if (!draftComment.trim()) return;
    setSubmittingComment(true);
    setCommentError(null);
    try {
      await submitFeedbackComment({
        feedbackPostId: postId,
        authorId: user.id,
        body: draftComment.trim(),
        isAnonymous: false,
      });
      await queryClient.invalidateQueries({ queryKey: commentsQueryKey(postId) });
      setDraftComment('');
    } catch (err) {
      setCommentError(err instanceof Error ? err.message : 'Could not post your comment.');
    } finally {
      setSubmittingComment(false);
    }
  }

  async function handleDeleteComment(commentId: number) {
    if (!supabase) return;
    try {
      await deleteFeedbackComment(supabase, commentId);
      queryClient.setQueryData(commentsQueryKey(postId), (prev: FeedbackCommentWithAuthorRow[] = []) =>
        prev.filter((c) => c.id !== commentId)
      );
    } catch (err) {
      console.error('failed to delete comment', err);
    }
  }

  function publicUrlFor(path: string): string {
    return supabase?.storage.from('user-photos').getPublicUrl(path).data.publicUrl ?? '';
  }

  if (!post) {
    return (
      <ThemedView style={styles.container}>
        <SafeAreaView edges={['top']} style={styles.content} />
      </ThemedView>
    );
  }

  return (
    <ThemedView style={styles.container}>
      <Stack.Screen options={{ title: post.title }} />
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <SafeAreaView edges={['top']} style={styles.hero}>
          <View style={styles.titleLine}>
            <KindIcon kind={post.kind} size={18} />
            <ThemedText style={styles.title}>{post.title}</ThemedText>
          </View>
          <ThemedText style={styles.byline}>
            {feedbackByline({ kind: post.kind, isAnonymous: post.is_anonymous, username: post.profiles.username })}
          </ThemedText>

          <Pressable style={styles.voteButton} onPress={handleToggleVote}>
            <SymbolView
              name={{ ios: upvoted ? 'arrowtriangle.up.fill' : 'arrowtriangle.up', android: 'arrow_upward', web: 'arrow_upward' }}
              size={16}
              tintColor={upvoted ? Palette.sunflowerGold : Palette.powderBlue}
            />
            <ThemedText style={[styles.voteCount, upvoted && styles.voteCountActive]}>
              {post.upvote_count} upvote{post.upvote_count === 1 ? '' : 's'}
            </ThemedText>
          </Pressable>
        </SafeAreaView>

        <ThemedText style={styles.description}>{post.description}</ThemedText>

        {post.image_path ? (
          <Image contentFit="cover" source={{ uri: publicUrlFor(post.image_path) }} style={styles.image} />
        ) : null}

        {post.author_id === user?.id ? (
          <Pressable style={styles.deletePostButton} onPress={() => deletePostMutation.mutate()}>
            <ThemedText style={styles.deletePostLabel}>Delete this post</ThemedText>
          </Pressable>
        ) : null}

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
                <ThemedText style={styles.commentAuthor}>
                  {comment.is_anonymous ? 'Anonymous' : comment.profiles.username}
                </ThemedText>
                <ThemedText style={styles.commentBody}>{comment.body}</ThemedText>
                {comment.author_id === user?.id ? (
                  <Pressable onPress={() => handleDeleteComment(comment.id)}>
                    <ThemedText style={styles.deleteCommentLabel}>Delete</ThemedText>
                  </Pressable>
                ) : null}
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
                value={draftComment}
                onChangeText={setDraftComment}
              />
              {commentError ? <ThemedText style={styles.error}>{commentError}</ThemedText> : null}
              <Pressable
                style={styles.commentSubmitButton}
                onPress={handleAddComment}
                disabled={submittingComment || !draftComment.trim()}>
                <ThemedText style={styles.commentSubmitLabel}>{submittingComment ? 'Posting…' : 'Post comment'}</ThemedText>
              </Pressable>
            </View>
          ) : (
            <Pressable onPress={() => router.push('/sign-in')}>
              <ThemedText style={styles.signInPrompt}>Sign in to comment.</ThemedText>
            </Pressable>
          )}
        </View>
      </ScrollView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: Palette.deepNavy,
    flex: 1,
  },
  content: {
    gap: 18,
    paddingBottom: 48,
  },
  hero: {
    gap: 8,
    paddingHorizontal: 18,
  },
  titleLine: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 8,
  },
  title: {
    color: Palette.mintCream,
    flex: 1,
    fontSize: 22,
    fontWeight: '800',
    lineHeight: 27,
  },
  byline: {
    color: Palette.powderBlue,
    fontSize: 13,
    fontWeight: '600',
  },
  voteButton: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    backgroundColor: Palette.glassStrong,
    borderColor: Palette.bone,
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 6,
    marginTop: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  voteCount: {
    color: Palette.powderBlue,
    fontSize: 13,
    fontWeight: '700',
  },
  voteCountActive: {
    color: Palette.sunflowerGold,
  },
  description: {
    color: Palette.mintCream,
    fontSize: 15,
    lineHeight: 22,
    paddingHorizontal: 18,
  },
  image: {
    backgroundColor: Palette.glassBlue,
    borderRadius: 12,
    height: 220,
    marginHorizontal: 18,
  },
  deletePostButton: {
    marginHorizontal: 18,
  },
  deletePostLabel: {
    color: Palette.coral,
    fontSize: 13,
    fontWeight: '700',
  },
  commentsSection: {
    borderTopColor: Palette.bone,
    borderTopWidth: 1,
    gap: 12,
    paddingHorizontal: 18,
    paddingTop: 16,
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
  commentAuthor: {
    color: Palette.mintCream,
    fontSize: 13,
    fontWeight: '700',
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
