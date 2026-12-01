'use client';

import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { HeartIcon } from '@phosphor-icons/react/ssr';

import { getMyPhotoLikeIds, likePhoto, unlikePhoto } from '@offmap/db';

import { useAuth } from '@/lib/auth-context';
import { getBrowserSupabase } from '@/lib/supabase/client';
import styles from './photo-like-button.module.css';

type PhotoLikeButtonProps = {
  photoId: number;
  initialLikeCount: number;
};

// Same shape as the feedback board's upvote button (getMyFeedbackVoteIds +
// optimistic ±1 on the parent row's denormalized count) — see
// feedback-detail.tsx's handleToggleVote.
export function PhotoLikeButton({ photoId, initialLikeCount }: PhotoLikeButtonProps) {
  const router = useRouter();
  const pathname = usePathname();
  const { user } = useAuth();
  const [liked, setLiked] = useState(false);
  const [count, setCount] = useState(initialLikeCount);

  useEffect(() => {
    if (!user) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLiked(false);
      return;
    }
    getMyPhotoLikeIds(getBrowserSupabase(), user.id)
      .then((ids) => setLiked(ids.includes(photoId)))
      .catch((err) => console.error('failed to load my photo likes', err));
  }, [user, photoId]);

  async function handleToggle() {
    if (!user) {
      router.push(`/sign-in?next=${encodeURIComponent(pathname)}`);
      return;
    }
    const supabase = getBrowserSupabase();
    const nowLiked = !liked;
    setLiked(nowLiked);
    setCount((c) => c + (nowLiked ? 1 : -1));
    try {
      if (nowLiked) await likePhoto(supabase, user.id, photoId);
      else await unlikePhoto(supabase, user.id, photoId);
    } catch (err) {
      console.error('failed to toggle photo like', err);
      setLiked(!nowLiked);
      setCount((c) => c + (nowLiked ? -1 : 1));
    }
  }

  return (
    <button
      type="button"
      className={`${styles.likeBtn} ${liked ? styles.liked : ''}`}
      onClick={handleToggle}
      aria-pressed={liked}
    >
      <HeartIcon weight={liked ? 'fill' : 'regular'} size={16} />
      {count} like{count === 1 ? '' : 's'}
    </button>
  );
}
