'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

import { useAuth } from '@/lib/auth-context';
import { toggleBeen, useBeenIds } from '@/lib/been';
import { AstronautFlagIcon } from './icons/astronaut-flag-icon';
import styles from './been-button.module.css';

// Same timing and burst as FavoriteButton, so the two corner buttons feel
// like one set.
const BURST_LINE_COUNT = 6;
const BURST_DURATION_MS = 500;

type BeenButtonProps = {
  kind: 'event' | 'venue';
  id: number;
  onChange?: (been: boolean) => void;
  className?: string;
};

// Mirrors FavoriteButton exactly (same optimistic toggle via been.ts, same
// sign-in redirect, same card-corner positioning, same burst on marking) — a
// separate "been there" marker, not a variant of saving/hearting. The burst
// is gold to match the marked color, and the bounce adds a small tilt like a
// flag being planted.
export function BeenButton({ kind, id, onChange, className }: BeenButtonProps) {
  const router = useRouter();
  const { user } = useAuth();
  const beenIds = useBeenIds(user?.id ?? null);
  const been = kind === 'event' ? beenIds.events.has(id) : beenIds.venues.has(id);
  const [bursting, setBursting] = useState(false);

  useEffect(() => {
    if (!bursting) return;
    const timer = window.setTimeout(() => setBursting(false), BURST_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [bursting]);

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
      if (nowBeen) setBursting(true);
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
      <AstronautFlagIcon size={24} className={bursting ? styles.plant : undefined} />
      {bursting ? (
        <span className={styles.burst} aria-hidden="true">
          {Array.from({ length: BURST_LINE_COUNT }).map((_, i) => (
            <span key={i} className={styles.burstLine} style={{ '--i': i } as React.CSSProperties} />
          ))}
        </span>
      ) : null}
    </button>
  );
}
