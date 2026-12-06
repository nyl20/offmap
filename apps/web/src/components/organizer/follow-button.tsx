'use client';

import { useRouter } from 'next/navigation';
import { BellRingingIcon, CheckIcon } from '@phosphor-icons/react/ssr';

import { useAuth } from '@/lib/auth-context';
import { toggleFollow, useFollows } from '@/lib/follows';
import styles from './follow-button.module.css';

type FollowButtonProps = {
  organizerId: string;
  organizerName: string;
  /** Server-rendered follower_count; omit to hide the number. */
  initialCount?: number;
  size?: 'sm' | 'md';
};

export function FollowButton({ organizerId, organizerName, initialCount, size = 'md' }: FollowButtonProps) {
  const router = useRouter();
  const { user } = useAuth();
  const follows = useFollows(user?.id ?? null);
  const following = follows.ids.has(organizerId);
  const isSelf = user?.id === organizerId;
  const count = initialCount == null ? null : Math.max(0, initialCount + (follows.delta.get(organizerId) ?? 0));

  if (isSelf) {
    return count != null ? <span className={styles.count}>{`${count.toLocaleString()} ${count === 1 ? 'follower' : 'followers'}`}</span> : null;
  }

  async function onClick() {
    if (!user) {
      router.push(`/sign-in?next=${encodeURIComponent(window.location.pathname)}`);
      return;
    }
    try {
      await toggleFollow(organizerId, user.id);
    } catch (err) {
      console.error('follow failed', err);
    }
  }

  return (
    <span className={styles.wrap}>
      <button
        type="button"
        className={`${styles.button} ${styles[size]} ${following ? styles.following : ''}`}
        aria-pressed={following}
        aria-label={following ? `Unfollow ${organizerName}` : `Follow ${organizerName} to hear about new events`}
        onClick={onClick}
      >
        {following ? <CheckIcon size={14} weight="bold" /> : <BellRingingIcon size={14} weight="bold" />}
        {following ? 'Following' : 'Follow'}
      </button>
      {count != null ? <span className={styles.count}>{`${count.toLocaleString()} ${count === 1 ? 'follower' : 'followers'}`}</span> : null}
    </span>
  );
}
