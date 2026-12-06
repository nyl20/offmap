'use client';

import { useRouter } from 'next/navigation';
import { CheckCircleIcon, HandWavingIcon } from '@phosphor-icons/react/ssr';

import { useAuth } from '@/lib/auth-context';
import { toggleGoing, useGoing } from '@/lib/going';
import styles from './going-button.module.css';

type GoingButtonProps = {
  eventId: number;
  /** Server-rendered going_count; the button adds this visitor's own toggles on top. */
  initialCount: number;
  className?: string;
};

// Public "I'm going" + count. Mirrors FavoriteButton's optimistic toggle and
// sign-in redirect, but as a labeled pill (it carries a number).
export function GoingButton({ eventId, initialCount, className }: GoingButtonProps) {
  const router = useRouter();
  const { user } = useAuth();
  const going = useGoing(user?.id ?? null);
  const isGoing = going.ids.has(eventId);
  const count = Math.max(0, initialCount + (going.countDelta.get(eventId) ?? 0));

  async function handleClick(event: React.MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (!user) {
      router.push(`/sign-in?next=${encodeURIComponent(window.location.pathname)}`);
      return;
    }
    try {
      await toggleGoing(eventId, user.id);
    } catch (err) {
      console.error('failed to toggle going', err);
    }
  }

  return (
    <button
      type="button"
      className={`${styles.going} ${isGoing ? styles.active : ''} ${className ?? ''}`}
      aria-pressed={isGoing}
      onClick={handleClick}
    >
      {isGoing ? <CheckCircleIcon weight="fill" size={16} /> : <HandWavingIcon weight="regular" size={16} />}
      <span>{isGoing ? 'Going' : 'I’m going'}</span>
      {count > 0 ? <span className={styles.count}>{count.toLocaleString()}</span> : null}
    </button>
  );
}
