import { getFeedbackPosts, getMyFeedbackVoteIds, type FeedbackKind, type FeedbackPostWithAuthorRow } from '@offmap/db';
import { feedbackByline, feedbackTrophyEmoji } from '@offmap/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { KindIcon } from '@/components/feedback/kind-icon';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Palette } from '@/constants/theme';
import { castFeedbackVote, retractFeedbackVote } from '@/data/feedback';
import { useAuth } from '@/lib/auth-context';
import { supabase } from '@/lib/supabase';

const TROPHY_TINTS = {
  gold: { border: '#F6AE2D', background: 'rgba(246, 174, 45, 0.14)' },
  silver: { border: '#C7CDD6', background: 'rgba(199, 205, 214, 0.14)' },
  bronze: { border: '#CD8A4E', background: 'rgba(205, 138, 78, 0.14)' },
} as const;

function trophyTintFor(rank: number) {
  if (rank === 0) return TROPHY_TINTS.gold;
  if (rank === 1) return TROPHY_TINTS.silver;
  if (rank === 2) return TROPHY_TINTS.bronze;
  return null;
}

const feedbackPostsQueryKey = (kind: FeedbackKind | null) => ['feedback-posts', kind];
const myFeedbackVotesQueryKey = (userId: string | undefined) => ['my-feedback-votes', userId];

const KIND_FILTERS: { key: FeedbackKind | null; label: string }[] = [
  { key: null, label: 'All' },
  { key: 'feature', label: 'Features' },
  { key: 'bug', label: 'Bugs' },
];

export default function FeedbackBoardScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [kindFilter, setKindFilter] = useState<FeedbackKind | null>(null);

  const { data: posts = [] } = useQuery({
    queryKey: feedbackPostsQueryKey(kindFilter),
    queryFn: () =>
      supabase
        ? getFeedbackPosts(supabase, { kind: kindFilter ?? undefined })
        : Promise.resolve([] as FeedbackPostWithAuthorRow[]),
  });

  const { data: myVoteIds = [] } = useQuery({
    queryKey: myFeedbackVotesQueryKey(user?.id),
    queryFn: () => (supabase && user ? getMyFeedbackVoteIds(supabase, user.id) : Promise.resolve([] as number[])),
    enabled: !!user,
  });
  const myVoteIdSet = useMemo(() => new Set(myVoteIds), [myVoteIds]);

  const voteMutation = useMutation({
    mutationFn: async ({ postId, upvoted }: { postId: number; upvoted: boolean }) => {
      if (!user) throw new Error('Not signed in');
      if (upvoted) await retractFeedbackVote(user.id, postId);
      else await castFeedbackVote(user.id, postId);
      return { postId, upvoted };
    },
    onSuccess: ({ postId, upvoted }) => {
      queryClient.setQueryData(myFeedbackVotesQueryKey(user?.id), (prev: number[] = []) =>
        upvoted ? prev.filter((id) => id !== postId) : [...prev, postId]
      );
      queryClient.setQueryData(feedbackPostsQueryKey(kindFilter), (prev: FeedbackPostWithAuthorRow[] = []) =>
        prev.map((p) => (p.id === postId ? { ...p, upvote_count: p.upvote_count + (upvoted ? -1 : 1) } : p))
      );
    },
  });

  function handleToggleVote(postId: number) {
    if (!user) {
      router.push('/sign-in');
      return;
    }
    voteMutation.mutate({ postId, upvoted: myVoteIdSet.has(postId) });
  }

  function handleShare() {
    if (!user) {
      router.push('/sign-in');
      return;
    }
    router.push('/feedback/new');
  }

  const publicPosts = useMemo(() => posts.filter((p) => p.visibility === 'public'), [posts]);
  const myPrivatePosts = useMemo(
    () => posts.filter((p) => p.visibility === 'dev_only' && p.author_id === user?.id),
    [posts, user?.id]
  );

  return (
    <ThemedView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <SafeAreaView edges={['top']} style={styles.hero}>
          <ThemedText style={styles.title}>Feature requests & bugs</ThemedText>
          <ThemedText style={styles.subtitle}>Vote up what matters most, or share something new.</ThemedText>
          <Pressable style={styles.submitButton} onPress={handleShare}>
            <ThemedText style={styles.submitButtonText}>Share an idea or bug</ThemedText>
          </Pressable>
        </SafeAreaView>

        <View style={styles.filterRow}>
          {KIND_FILTERS.map((filter) => (
            <Pressable
              key={filter.label}
              style={[styles.filterPill, kindFilter === filter.key && styles.filterPillActive]}
              onPress={() => setKindFilter(filter.key)}>
              <ThemedText style={[styles.filterPillText, kindFilter === filter.key && styles.filterPillTextActive]}>
                {filter.label}
              </ThemedText>
            </Pressable>
          ))}
        </View>

        <View style={styles.list}>
          {publicPosts.length === 0 ? (
            <ThemedText themeColor="textSecondary" style={styles.empty}>
              Nothing here yet — be the first to share an idea or report a bug.
            </ThemedText>
          ) : (
            publicPosts.map((post, index) => (
              <FeedbackRow
                key={post.id}
                post={post}
                rank={index}
                upvoted={myVoteIdSet.has(post.id)}
                onPress={() => router.push(`/feedback/${post.id}`)}
                onToggleVote={() => handleToggleVote(post.id)}
              />
            ))
          )}
        </View>

        {myPrivatePosts.length > 0 ? (
          <View style={styles.privateSection}>
            <ThemedText style={styles.privateSectionTitle}>Sent to the dev team (private)</ThemedText>
            {myPrivatePosts.map((post) => (
              <Pressable key={post.id} style={styles.privateRow} onPress={() => router.push(`/feedback/${post.id}`)}>
                <KindIcon kind={post.kind} size={16} />
                <ThemedText style={styles.privateRowTitle} numberOfLines={1}>
                  {post.title}
                </ThemedText>
              </Pressable>
            ))}
          </View>
        ) : null}
      </ScrollView>
    </ThemedView>
  );
}

function FeedbackRow({
  post,
  rank,
  upvoted,
  onPress,
  onToggleVote,
}: {
  post: FeedbackPostWithAuthorRow;
  rank: number;
  upvoted: boolean;
  onPress: () => void;
  onToggleVote: () => void;
}) {
  const trophy = feedbackTrophyEmoji(rank);
  const tint = trophyTintFor(rank);

  return (
    <View style={[styles.row, tint && { backgroundColor: tint.background, borderColor: tint.border }]}>
      <Pressable style={styles.voteButton} onPress={onToggleVote}>
        <SymbolView
          name={{ ios: upvoted ? 'arrowtriangle.up.fill' : 'arrowtriangle.up', android: 'arrow_upward', web: 'arrow_upward' }}
          size={15}
          tintColor={upvoted ? Palette.sunflowerGold : Palette.powderBlue}
        />
        <ThemedText style={[styles.voteCount, upvoted && styles.voteCountActive]}>{post.upvote_count}</ThemedText>
      </Pressable>

      <Pressable style={styles.rowBody} onPress={onPress}>
        <View style={styles.rowTitleLine}>
          {trophy ? <ThemedText style={styles.trophy}>{trophy}</ThemedText> : null}
          <KindIcon kind={post.kind} size={15} />
          <ThemedText style={styles.rowTitle} numberOfLines={1}>
            {post.title}
          </ThemedText>
        </View>
        <ThemedText style={styles.rowByline}>
          {feedbackByline({ kind: post.kind, isAnonymous: post.is_anonymous, username: post.profiles.username })}
        </ThemedText>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: Palette.deepNavy,
    flex: 1,
  },
  content: {
    gap: 18,
    paddingBottom: 40,
  },
  hero: {
    gap: 10,
    paddingHorizontal: 18,
  },
  title: {
    color: Palette.mintCream,
    fontSize: 24,
    fontWeight: '800',
    lineHeight: 28,
  },
  subtitle: {
    color: Palette.powderBlue,
    fontSize: 14,
    fontWeight: '600',
    lineHeight: 19,
  },
  submitButton: {
    alignItems: 'center',
    backgroundColor: Palette.sunflowerGold,
    borderRadius: 10,
    justifyContent: 'center',
    minHeight: 48,
    marginTop: 4,
  },
  submitButtonText: {
    color: Palette.deepNavy,
    fontSize: 14,
    fontWeight: '800',
  },
  filterRow: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 18,
  },
  filterPill: {
    backgroundColor: Palette.glassStrong,
    borderColor: Palette.bone,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  filterPillActive: {
    backgroundColor: Palette.sunflowerGold,
    borderColor: Palette.sunflowerGold,
  },
  filterPillText: {
    color: Palette.mintCream,
    fontSize: 13,
    fontWeight: '700',
  },
  filterPillTextActive: {
    color: Palette.deepNavy,
  },
  list: {
    gap: 10,
    paddingHorizontal: 18,
  },
  empty: {
    fontSize: 14,
    lineHeight: 20,
  },
  row: {
    alignItems: 'center',
    backgroundColor: Palette.glassStrong,
    borderColor: Palette.bone,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 12,
    padding: 12,
  },
  voteButton: {
    alignItems: 'center',
    gap: 2,
    minWidth: 36,
  },
  voteCount: {
    color: Palette.powderBlue,
    fontSize: 12,
    fontWeight: '800',
  },
  voteCountActive: {
    color: Palette.sunflowerGold,
  },
  rowBody: {
    flex: 1,
    gap: 4,
  },
  rowTitleLine: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 6,
  },
  trophy: {
    fontSize: 16,
  },
  rowTitle: {
    color: Palette.mintCream,
    flex: 1,
    fontSize: 15,
    fontWeight: '700',
  },
  rowByline: {
    color: Palette.powderBlue,
    fontSize: 12,
    fontWeight: '600',
  },
  privateSection: {
    gap: 8,
    paddingHorizontal: 18,
  },
  privateSectionTitle: {
    color: Palette.powderBlue,
    fontSize: 13,
    fontWeight: '700',
  },
  privateRow: {
    alignItems: 'center',
    backgroundColor: Palette.glass,
    borderColor: Palette.bone,
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  privateRowTitle: {
    color: Palette.mintCream,
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
  },
});
