'use client';

import { useRouter } from 'next/navigation';

import { useAuth } from '@/lib/auth-context';
import { toggleBeen, useBeenIds } from '@/lib/been';
import { AstronautFlagIcon } from './icons/astronaut-flag-icon';
import styles from './been-button.module.css';

type BeenButtonProps = {
  kind: 'event' | 'venue';
  id: number;
  onChange?: (been: boolean) => void;
  className?: string;
};

// Mirrors FavoriteButton exactly (same optimistic toggle via been.ts, same
// sign-in redirect, same card-corner positioning) — a separate "been there"
// marker, not a variant of saving/hearting. No burst animation: that's
// heart-specific flair, not part of the shape being mirrored.
export function BeenButton({ kind, id, onChange, className }: BeenButtonProps) {
  const router = useRouter();
  const { user } = useAuth();
  const beenIds = useBeenIds(user?.id ?? null);
  const been = kind === 'event' ? beenIds.events.has(id) : beenIds.venues.has(id);

  async function handleClick(event: React.MouseEvent) {
    // The button floats over the card's <Link> — stop the click from also
    // triggering navigation to the event/venue detail page.
    event.preventDefault();
    event.stopPropagation();

    if (!user) {
      router.push(`/sign-in?next=${encodeURIComponent(window.location.pathname)}`);
      return;
    }

    try {
      const nowBeen = await toggleBeen(kind, id, user.id);
      onChange?.(nowBeen);
    } catch (err) {
      console.error('failed to toggle been state', err);
    }
  }

  return (
    <button
      type="button"
      className={`${styles.been} ${been ? styles.marked : ''} ${className ?? ''}`}
      aria-label={been ? 'Remove visited mark' : 'Mark as been here'}
      aria-pressed={been}
      onClick={handleClick}
    >
      <AstronautFlagIcon size={16} />
    </button>
  );
}
