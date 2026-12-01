'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { deletePhotoComment, getPhotoComments, insertPhotoComment, type PhotoCommentWithAuthorRow } from '@offmap/db';
import { formatRelativeTime } from '@offmap/shared';

import { Button } from '@/components/ui/button';
import { useAuth } from '@/lib/auth-context';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { ReportButton } from './report-button';
import styles from './photo-comments.module.css';

type PhotoCommentsProps = { photoId: number };

// Flat list + inline form, mirroring feedback-detail.tsx's comment section
// (same insert-then-append-with-blank-username shape — a known small gap:
// a freshly-posted comment briefly shows no author name until next load,
// same as that precedent).
export function PhotoComments({ photoId }: PhotoCommentsProps) {
  const { user } = useAuth();
  const pathname = usePathname();
  const [comments, setComments] = useState<PhotoCommentWithAuthorRow[] | null>(null);
  const [draft, setDraft] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getPhotoComments(getBrowserSupabase(), photoId)
      .then((rows) => {
        if (!cancelled) setComments(rows);
      })
      .catch((err) => {
        console.error('failed to load photo comments', err);
        if (!cancelled) setComments([]);
      });
    return () => {
      cancelled = true;
    };
  }, [photoId]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!user || !draft.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const comment = await insertPhotoComment(getBrowserSupabase(), {
        photoId,
        authorId: user.id,
        body: draft.trim(),
      });
      setComments((prev) => [...(prev ?? []), { ...comment, profiles: { username: '' } }]);
      setDraft('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not post your comment.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(commentId: number) {
    try {
      await deletePhotoComment(getBrowserSupabase(), commentId);
      setComments((prev) => prev?.filter((c) => c.id !== commentId) ?? prev);
    } catch (err) {
      console.error('failed to delete photo comment', err);
    }
  }

  if (comments === null) return null;

  return (
    <div className={styles.comments}>
      <h3 className={styles.title}>Comments{comments.length > 0 ? ` (${comments.length})` : ''}</h3>

      {comments.length === 0 ? (
        <p className={styles.empty}>No comments yet.</p>
      ) : (
        <ul className={styles.list}>
          {comments.map((comment) => (
            <li key={comment.id} className={styles.comment}>
              <div className={styles.commentHead}>
                <span className={styles.author}>{comment.profiles.username}</span>
                <span className={styles.time}>{formatRelativeTime(comment.created_at)}</span>
              </div>
              <p className={styles.body}>{comment.body}</p>
              <div className={styles.commentFooter}>
                {comment.author_id === user?.id ? (
                  <button type="button" className={styles.deleteBtn} onClick={() => handleDelete(comment.id)}>
                    Delete
                  </button>
                ) : (
                  <ReportButton photoCommentId={comment.id} />
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {user ? (
        <form className={styles.form} onSubmit={handleSubmit}>
          <textarea
            className={styles.input}
            placeholder="Add a comment…"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          {error ? <p className={styles.error}>{error}</p> : null}
          <Button type="submit" disabled={submitting || !draft.trim()}>
            {submitting ? 'Posting…' : 'Post comment'}
          </Button>
        </form>
      ) : (
        <p className={styles.signInPrompt}>
          <Link href={`/sign-in?next=${encodeURIComponent(pathname)}`}>Sign in</Link> to comment.
        </p>
      )}
    </div>
  );
}
