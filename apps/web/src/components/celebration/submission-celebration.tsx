'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import confetti from 'canvas-confetti';
import {
  getApprovedSubmissionsByUser,
  getUncelebratedSubmissions,
  markSubmissionsCelebrated,
  type MySubmissionRow,
} from '@offmap/db';
import { resolveDisplayImageUrl } from '@offmap/shared';

import { waitForSplash } from '@/components/splash/splash-state';
import { useTour } from '@/components/tour/tour-provider';
import { useAuth } from '@/lib/auth-context';
import { mapMakerStatus } from '@/lib/map-maker';
import { publicPhotoUrl } from '@/lib/photo-url';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { POINTS } from '@/lib/use-profile-activity';
import styles from './submission-celebration.module.css';

// One-time "thank you" for approved community submissions: the first time
// the submitter opens the site after an admin approves their /suggest entry,
// confetti + a polaroid of the place. Shown once per submission
// (community_submissions.celebrated_at, set via mark_submissions_celebrated),
// after the intro splash and any running tour.

const SPLASH_WAIT_MAX_MS = 15000;
const SETTLE_MS = 700;
const COLORS = ['#395d52', '#a9c4ba', '#d9b96a', '#9aa8e8', '#e2694f', '#f2a594', '#fffdf8'];

// localStorage guard so a second open tab doesn't replay it before the RPC lands.
const seenKey = (userId: string) => `offmap-celebrated:${userId}`;
function locallySeen(userId: string): Set<number> {
  try {
    return new Set(JSON.parse(window.localStorage.getItem(seenKey(userId)) ?? '[]') as number[]);
  } catch {
    return new Set();
  }
}
function rememberSeen(userId: string, ids: number[]) {
  try {
    const all = [...new Set([...locallySeen(userId), ...ids])].slice(-200);
    window.localStorage.setItem(seenKey(userId), JSON.stringify(all));
  } catch {
    // storage disabled: the RPC still records it server-side
  }
}

export type CelebrationItem = { id: number; name: string; href: string | null; imageUrl: string | null };

function toItem(s: MySubmissionRow): CelebrationItem {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
  const listing = s.venues ?? s.events;
  return {
    id: s.id,
    name: s.venues?.name ?? s.events?.title ?? s.name,
    href: s.venue_id ? `/venue/${s.venue_id}` : s.event_id ? `/event/${s.event_id}` : null,
    imageUrl: resolveDisplayImageUrl(listing, supabaseUrl) ?? publicPhotoUrl(s.image_storage_path),
  };
}

let pinShape: confetti.Shape | null = null;
function shapes(): confetti.Shape[] {
  try {
    pinShape ??= confetti.shapeFromPath({
      path: 'M12 1.6c-5.4 0-9.6 4.1-9.6 9.3 0 6.4 7.7 13.6 9.1 14.9.3.3.7.3 1 0 1.4-1.3 9.1-8.6 9.1-14.9C21.6 5.7 17.4 1.6 12 1.6z',
    });
    return ['square', 'circle', 'star', pinShape];
  } catch {
    return ['square', 'circle', 'star'];
  }
}

function burst(origin: { x: number; y: number }, big: boolean) {
  const base = {
    origin,
    colors: COLORS,
    shapes: shapes(),
    zIndex: 1000,
    disableForReducedMotion: true,
    scalar: 1.1,
  };
  if (big) {
    confetti({ ...base, particleCount: 90, spread: 75, startVelocity: 48, angle: 60, origin: { x: 0.1, y: 0.75 } });
    confetti({ ...base, particleCount: 90, spread: 75, startVelocity: 48, angle: 120, origin: { x: 0.9, y: 0.75 } });
    window.setTimeout(() => confetti({ ...base, particleCount: 60, spread: 120, startVelocity: 30, ticks: 260 }), 250);
  } else {
    confetti({ ...base, particleCount: 36, spread: 90, startVelocity: 22, ticks: 160, gravity: 0.9 });
  }
}

export function SubmissionCelebration() {
  const { user, loading } = useAuth();
  const { activeTourId } = useTour();
  const [items, setItems] = useState<CelebrationItem[]>([]);
  const [approvedCount, setApprovedCount] = useState(0);
  const userId = user?.id ?? null;

  // Fetch once per signed-in user, after the splash.
  useEffect(() => {
    if (loading || !userId) return;
    let cancelled = false;
    (async () => {
      await waitForSplash(SPLASH_WAIT_MAX_MS);
      await new Promise((r) => window.setTimeout(r, SETTLE_MS));
      try {
        const supabase = getBrowserSupabase();
        const rows = await getUncelebratedSubmissions(supabase, userId);
        const seen = locallySeen(userId);
        const fresh = rows.filter((r) => !seen.has(r.id));
        if (cancelled || !fresh.length) return;
        const approved = await getApprovedSubmissionsByUser(supabase, userId).catch(() => []);
        if (cancelled) return;
        rememberSeen(userId, fresh.map((r) => r.id));
        setApprovedCount(approved.length);
        setItems(fresh.map(toItem));
      } catch {
        // Migration not applied yet, or offline: just skip the party.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loading, userId]);

  // Don't talk over a tour; open once it's done.
  const open = items.length > 0 && !activeTourId;

  const close = useCallback(() => {
    const ids = items.map((i) => i.id);
    setItems([]);
    if (ids.length) markSubmissionsCelebrated(getBrowserSupabase(), ids).catch(() => {});
  }, [items]);

  if (!open) return null;
  return <CelebrationDialog items={items} approvedCount={approvedCount} onClose={close} />;
}

/** The popup itself (confetti, polaroid, copy). Presentational: no data access. */
export function CelebrationDialog({
  items,
  approvedCount,
  onClose,
}: {
  items: CelebrationItem[];
  approvedCount: number;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(0);
  const pinRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    burst({ x: 0.5, y: 0.4 }, true);
  }, []);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  // The pin "lands" on the polaroid: a little puff of confetti from there.
  const onPinLanded = useCallback((e: React.AnimationEvent) => {
    // Fires for both the drop and the bounce; only the landing gets a puff.
    if (!e.animationName.includes('pinDrop')) return;
    const el = pinRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    burst({ x: (r.left + r.width / 2) / window.innerWidth, y: (r.top + r.height) / window.innerHeight }, false);
  }, []);

  // Portals into <body>; never render on the server.
  if (typeof document === 'undefined' || !items.length) return null;
  const item = items[Math.min(index, items.length - 1)];
  const isLast = index >= items.length - 1;
  const maker = mapMakerStatus(approvedCount);
  const justUnlocked = maker.tier && approvedCount - items.length < maker.tier.at;

  return createPortal(
    <div className={styles.backdrop} onClick={onClose}>
      <div
        className={styles.card}
        role="dialog"
        aria-modal="true"
        aria-labelledby="celebration-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className={styles.photoWrap} key={item.id}>
          <figure className={styles.polaroid}>
            <span className={`${styles.tape} ${styles.tapeLeft}`} aria-hidden="true" />
            <span className={`${styles.tape} ${styles.tapeRight}`} aria-hidden="true" />
            <div className={styles.photo}>
              {item.imageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={item.imageUrl} alt="" />
              ) : (
                <div className={styles.photoEmpty} aria-hidden="true">
                  <svg viewBox="0 0 64 64">
                    <path d="M8 46c8-10 14-14 22-8s14 2 26-10" />
                    <path d="M10 20c6 2 10-2 16 0s8 6 14 4" />
                    <circle cx="46" cy="18" r="5" />
                  </svg>
                </div>
              )}
            </div>
            <figcaption className={styles.caption}>{item.name}</figcaption>
          </figure>
          <span ref={pinRef} className={styles.pin} onAnimationEnd={onPinLanded} aria-hidden="true">
            <svg viewBox="0 0 24 28">
              <path
                d="M12 1.6c-5.4 0-9.6 4.1-9.6 9.3 0 6.4 7.7 13.6 9.1 14.9.3.3.7.3 1 0 1.4-1.3 9.1-8.6 9.1-14.9C21.6 5.7 17.4 1.6 12 1.6z"
                className={styles.pinBody}
              />
              <path
                d="M12 15.4s-4.1-2.6-4.1-5.3c0-1.4 1.1-2.4 2.3-2.4.8 0 1.5.4 1.8 1.1.3-.7 1-1.1 1.8-1.1 1.2 0 2.3 1 2.3 2.4 0 2.7-4.1 5.3-4.1 5.3z"
                className={styles.pinHeart}
              />
            </svg>
          </span>
        </div>

        <div className={styles.copy}>
          <h2 id="celebration-title" className={styles.title}>
            Thank you!
            <svg className={styles.squiggle} viewBox="0 0 220 16" preserveAspectRatio="none" aria-hidden="true">
              <path d="M3 10c18-8 30 6 48 0s30-8 48 0 30 6 48 0 30-8 48 0 18 2 22 0" />
            </svg>
          </h2>
          <p className={styles.body}>
            Your submission <strong>{item.name}</strong> was approved — it’s on the map now!
          </p>

          <div className={styles.rewards}>
            <span className={styles.points}>+{POINTS.suggestion} explorer points</span>
            {maker.tier ? (
              <span className={styles.badge} title={maker.tier.blurb}>
                {justUnlocked ? 'Unlocked: ' : ''}
                {maker.tier.name}
              </span>
            ) : null}
          </div>
          {maker.next ? (
            <div className={styles.progress} aria-label={`${maker.count} of ${maker.next.at} to ${maker.next.name}`}>
              <span className={styles.progressBar}>
                <span style={{ width: `${Math.round(maker.progress * 100)}%` }} />
              </span>
              <span className={styles.progressText}>
                {maker.count} of {maker.next.at} to {maker.next.name}
              </span>
            </div>
          ) : null}

          <div className={styles.actions}>
            {item.href ? (
              <Link href={item.href} className={styles.primary} onClick={onClose}>
                See it on the map
              </Link>
            ) : null}
            {isLast ? (
              <button type="button" className={styles.secondary} onClick={onClose} autoFocus>
                Yay!
              </button>
            ) : (
              <button type="button" className={styles.secondary} onClick={() => setIndex((i) => i + 1)} autoFocus>
                Next ({index + 1} of {items.length})
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
