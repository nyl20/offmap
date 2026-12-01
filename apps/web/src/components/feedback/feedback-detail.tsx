'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';

import {
  deleteFeedbackComment,
  deleteFeedbackPost,
  getFeedbackComments,
  getFeedbackPostById,
  getMyFeedbackVoteIds,
  insertFeedbackComment,
  removeFeedbackVote,
  upvoteFeedbackPost,
  type FeedbackCommentWithAuthorRow,
  type FeedbackPostWithAuthorRow,
} from '@offmap/db';
import { feedbackByline } from '@offmap/shared';

import { Button } from '@/components/ui/button';
import { useAuth } from '@/lib/auth-context';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { KindIcon } from './kind-icon';
import styles from './feedback-detail.module.css';

type FeedbackDetailProps = { postId: number };

export function FeedbackDetail({ postId }: FeedbackDetailProps) {
  const { user } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const [post, setPost] = useState<FeedbackPostWithAuthorRow | null | undefined>(undefined);
  const [comments, setComments] = useState<FeedbackCommentWithAuthorRow[]>([]);
  const [upvoted, setUpvoted] = useState(false);
  const [draftComment, setDraftComment] = useState('');
  const [submittingComment, setSubmittingComment] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const supabase = getBrowserSupabase();
    Promise.all([getFeedbackPostById(supabase, postId), getFeedbackComments(supabase, postId)])
      .then(([postRow, commentRows]) => {
        if (cancelled) return;
        setPost(postRow);
        setComments(commentRows);
      })
      .catch((err) => {
        console.error('failed to load feedback post', err);
        if (!cancelled) setPost(null);
      });
    return () => {
      cancelled = true;
    };
  }, [postId]);

  useEffect(() => {
    if (!user) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setUpvoted(false);
      return;
    }
    getMyFeedbackVoteIds(getBrowserSupabase(), user.id)
      .then((ids) => setUpvoted(ids.includes(postId)))
      .catch((err) => console.error('failed to load my feedback votes', err));
  }, [user, postId]);

  function publicUrlFor(path: string): string {
    return getBrowserSupabase().storage.from('user-photos').getPublicUrl(path).data.publicUrl;
  }

  async function handleToggleVote() {
    if (!user) {
      router.push(`/sign-in?next=${encodeURIComponent(pathname)}`);
      return;
    }
    const supabase = getBrowserSupabase();
    try {
      if (upvoted) await removeFeedbackVote(supabase, user.id, postId);
      else await upvoteFeedbackPost(supabase, user.id, postId);
      setUpvoted(!upvoted);
      setPost((prev) => (prev ? { ...prev, upvote_count: prev.upvote_count + (upvoted ? -1 : 1) } : prev));
    } catch (err) {
      console.error('failed to toggle feedback vote', err);
    }
  }

  async function handleDeletePost() {
    try {
      await deleteFeedbackPost(getBrowserSupabase(), postId);
      router.push('/feedback');
    } catch (err) {
      console.error('failed to delete feedback post', err);
    }
  }

  async function handleAddComment(e: FormEvent) {
    e.preventDefault();
    if (!user || !draftComment.trim()) return;
    setSubmittingComment(true);
    setError(null);
    try {
      const comment = await insertFeedbackComment(getBrowserSupabase(), {
        feedbackPostId: postId,
        authorId: user.id,
        body: draftComment.trim(),
        isAnonymous: false,
      });
      setComments((prev) => [...prev, { ...comment, profiles: { username: '' } }]);
      setDraftComment('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not post your comment.');
    } finally {
      setSubmittingComment(false);
    }
  }

  async function handleDeleteComment(commentId: number) {
    try {
      await deleteFeedbackComment(getBrowserSupabase(), commentId);
      setComments((prev) => prev.filter((c) => c.id !== commentId));
    } catch (err) {
      console.error('failed to delete feedback comment', err);
    }
  }

  if (post === undefined) return null;
  if (post === null) return <p className={styles.empty}>This post couldn&apos;t be found.</p>;

  return (
    <div className={styles.detail}>
      <div className={styles.head}>
        <div className={styles.titleLine}>
          <KindIcon kind={post.kind} size={20} />
          <h1 className={styles.title}>{post.title}</h1>
        </div>
        <p className={styles.byline}>
          {feedbackByline({ kind: post.kind, isAnonymous: post.is_anonymous, username: post.profiles.username })}
        </p>
        <button
          type="button"
          className={`${styles.voteButton} ${upvoted ? styles.voteButtonActive : ''}`}
          onClick={handleToggleVote}
          aria-pressed={upvoted}
        >
          <span className={styles.voteArrow}>▲</span>
          {post.upvote_count} upvote{post.upvote_count === 1 ? '' : 's'}
        </button>
      </div>

      <p className={styles.description}>{post.description}</p>

      {post.image_path ? (
        <div className={styles.image}>
          <Image src={publicUrlFor(post.image_path)} alt="" fill sizes="(max-width: 640px) 100vw, 640px" />
        </div>
      ) : null}

      {post.author_id === user?.id ? (
        <button type="button" className={styles.deletePostButton} onClick={handleDeletePost}>
          Delete this post
        </button>
      ) : null}

      <div className={styles.comments}>
        <h2 className={styles.commentsTitle}>Comments{comments.length > 0 ? ` (${comments.length})` : ''}</h2>

        {comments.length === 0 ? (
          <p className={styles.empty}>No comments yet.</p>
        ) : (
          <ul className={styles.commentList}>
            {comments.map((comment) => (
              <li key={comment.id} className={styles.comment}>
                <span className={styles.commentAuthor}>
                  {comment.is_anonymous ? 'Anonymous' : comment.profiles.username}
                </span>
                <p className={styles.commentBody}>{comment.body}</p>
                {comment.author_id === user?.id ? (
                  <button type="button" className={styles.deleteCommentButton} onClick={() => handleDeleteComment(comment.id)}>
                    Delete
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}

        {user ? (
          <form className={styles.commentForm} onSubmit={handleAddComment}>
            <textarea
              className={styles.commentInput}
              placeholder="Add a comment…"
              value={draftComment}
              onChange={(e) => setDraftComment(e.target.value)}
            />
            {error ? <p className={styles.error}>{error}</p> : null}
            <Button type="submit" disabled={submittingComment || !draftComment.trim()}>
              {submittingComment ? 'Posting…' : 'Post comment'}
            </Button>
          </form>
        ) : (
          <p className={styles.signInPrompt}>
            <Link href={`/sign-in?next=${encodeURIComponent(pathname)}`}>Sign in</Link> to comment.
          </p>
        )}
      </div>
    </div>
  );
}
