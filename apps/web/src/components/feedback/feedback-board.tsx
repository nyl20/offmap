'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

import {
  getFeedbackPosts,
  getMyFeedbackVoteIds,
  removeFeedbackVote,
  upvoteFeedbackPost,
  type FeedbackKind,
  type FeedbackPostWithAuthorRow,
} from '@offmap/db';

import { useAuth } from '@/lib/auth-context';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { SegmentedToggle } from '@/components/ui/segmented-toggle';
import { FeedbackListItem } from './feedback-list-item';
import { KindIcon } from './kind-icon';
import styles from './feedback-board.module.css';

const KIND_FILTER_ITEMS = [
  { key: 'all', label: 'All' },
  { key: 'feature', label: 'Features', icon: <KindIcon kind="feature" size={14} /> },
  { key: 'bug', label: 'Bugs', icon: <KindIcon kind="bug" size={14} /> },
];

export function FeedbackBoard() {
  const router = useRouter();
  const { user } = useAuth();
  const [kindFilter, setKindFilter] = useState<'all' | FeedbackKind>('all');
  const [posts, setPosts] = useState<FeedbackPostWithAuthorRow[] | null>(null);
  const [myVoteIds, setMyVoteIds] = useState<number[]>([]);

  useEffect(() => {
    let cancelled = false;
    const supabase = getBrowserSupabase();
    getFeedbackPosts(supabase, { kind: kindFilter === 'all' ? undefined : kindFilter })
      .then((rows) => {
        if (!cancelled) setPosts(rows);
      })
      .catch((err) => {
        console.error('failed to load feedback posts', err);
        if (!cancelled) setPosts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [kindFilter]);

  useEffect(() => {
    if (!user) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setMyVoteIds([]);
      return;
    }
    getMyFeedbackVoteIds(getBrowserSupabase(), user.id)
      .then(setMyVoteIds)
      .catch((err) => console.error('failed to load my feedback votes', err));
  }, [user]);

  const myVoteIdSet = useMemo(() => new Set(myVoteIds), [myVoteIds]);

  async function handleToggleVote(postId: number, upvoted: boolean) {
    if (!user) {
      router.push('/sign-in?next=/feedback');
      return;
    }
    const supabase = getBrowserSupabase();
    try {
      if (upvoted) {
        await removeFeedbackVote(supabase, user.id, postId);
        setMyVoteIds((prev) => prev.filter((id) => id !== postId));
      } else {
        await upvoteFeedbackPost(supabase, user.id, postId);
        setMyVoteIds((prev) => [...prev, postId]);
      }
      setPosts((prev) =>
        (prev ?? []).map((p) => (p.id === postId ? { ...p, upvote_count: p.upvote_count + (upvoted ? -1 : 1) } : p))
      );
    } catch (err) {
      console.error('failed to toggle feedback vote', err);
    }
  }

  const publicPosts = useMemo(() => (posts ?? []).filter((p) => p.visibility === 'public'), [posts]);
  const myPrivatePosts = useMemo(
    () => (posts ?? []).filter((p) => p.visibility === 'dev_only' && p.author_id === user?.id),
    [posts, user?.id]
  );

  return (
    <div className={styles.board}>
      <div className={styles.toolbar}>
        <SegmentedToggle
          items={KIND_FILTER_ITEMS}
          activeKey={kindFilter}
          onChange={(key) => setKindFilter(key as 'all' | FeedbackKind)}
          aria-label="Filter by feature or bug"
        />
        <Link href={user ? '/feedback/new' : '/sign-in?next=/feedback/new'} className={styles.shareButton}>
          Share an idea or bug
        </Link>
      </div>

      {posts === null ? null : publicPosts.length === 0 ? (
        <p className={styles.empty}>Nothing here yet — be the first to share an idea or report a bug.</p>
      ) : (
        <ul className={styles.list}>
          {publicPosts.map((post, index) => (
            <FeedbackListItem
              key={post.id}
              post={post}
              rank={index}
              upvoted={myVoteIdSet.has(post.id)}
              onToggleUpvote={() => handleToggleVote(post.id, myVoteIdSet.has(post.id))}
            />
          ))}
        </ul>
      )}

      {myPrivatePosts.length > 0 ? (
        <div className={styles.privateSection}>
          <h3 className={styles.privateTitle}>Sent to the dev team (private)</h3>
          <ul className={styles.list}>
            {myPrivatePosts.map((post) => (
              <li key={post.id} className={styles.privateRow}>
                <KindIcon kind={post.kind} size={15} />
                <Link href={`/feedback/${post.id}`} className={styles.privateRowTitle}>
                  {post.title}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
