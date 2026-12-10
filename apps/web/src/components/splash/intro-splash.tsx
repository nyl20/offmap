'use client';

import { CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { SPLASH_FINAL_FADE_MS, SPLASH_SWAP_COUNT, SPLASH_SESSION_SEEN_KEY, getSplashSwapDuration, getSplashWordForSwap } from '@offmap/shared';
import type { SplashWord } from '@offmap/shared';

import { SPLASH_PATTERNS } from './splash-patterns';
import styles from './intro-splash.module.css';

const FINAL_HOLD_MS = 244; // 65% of 375ms (the already-25%-faster value) — a further 35% faster.
const LAST_SWAP_INDEX = SPLASH_SWAP_COUNT - 1;
const FALLBACK_TRAVEL_PX = 48; // used only for the one frame before the real stage height is measured

type Phase = 'playing' | 'finishing' | 'done';

/** Dispatched on window when the splash finishes, so first-visit tours can wait for it. */
export const SPLASH_DONE_EVENT = 'offmap:splash-done';

// sessionStorage (not localStorage) is the whole trick: it survives a plain
// page refresh but is cleared when the tab/browser closes, so the splash
// replays on every fresh open without replaying on every reload.
function readSeen(): boolean {
  try {
    return window.sessionStorage.getItem(SPLASH_SESSION_SEEN_KEY) === 'true';
  } catch {
    return false;
  }
}

function markSeen() {
  try {
    window.sessionStorage.setItem(SPLASH_SESSION_SEEN_KEY, 'true');
  } catch {
    // Private browsing / storage disabled — splash will just replay next visit.
  }
}

export function IntroSplash() {
  const [skip, setSkip] = useState(true);
  const [phase, setPhase] = useState<Phase>('playing');
  const [swapIndex, setSwapIndex] = useState(0);
  const [exiting, setExiting] = useState<{ key: number; word: SplashWord; durationMs: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wordStageRef = useRef<HTMLSpanElement>(null);
  const [travelPx, setTravelPx] = useState(FALLBACK_TRAVEL_PX);

  // The scroll distance must exactly match the stage's own clipped height —
  // this is a continuous reel, not a fade: each word has to travel exactly
  // far enough to fully clear the window, no more and no less, or the
  // "strip" look breaks (gaps, or a leftover sliver of the previous word
  // still inside the window at the edge). Depends on `skip`: this markup
  // doesn't exist at all until `skip` flips to false (see below), so
  // wordStageRef is still null on the first commit — without this
  // dependency the ref never gets measured and travelPx stays stuck at the
  // FALLBACK_TRAVEL_PX guess for the entire splash.
  useLayoutEffect(() => {
    const el = wordStageRef.current;
    if (!el) return;
    const measure = () => setTravelPx(el.clientHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [skip]);

  useEffect(() => {
    // localStorage doesn't exist during SSR, so `skip` must start `true` to
    // match the server-rendered markup and only flip post-mount — the
    // standard pattern for avoiding a hydration mismatch on client-only
    // storage reads (same reasoning as next-themes and similar libraries).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSkip(readSeen());
  }, []);

  useEffect(() => {
    if (skip || phase !== 'playing') return;

    // Each word's own duration governs both how long its entrance animation
    // takes and how long it holds before the next swap fires — one strictly
    // decreasing value per word, so the whole sequence reads as a single
    // continuous acceleration ending on "community".
    const duration = getSplashSwapDuration(swapIndex);

    if (swapIndex < LAST_SWAP_INDEX) {
      timer.current = setTimeout(() => {
        // The exiting word must share the INCOMING word's duration, not its
        // own — they're one continuous reel motion starting at the same
        // instant, so they have to travel in lockstep. Reusing this word's
        // own (different) duration here was invisible under the old
        // fade-based crossfade but shows as a visible stutter now that both
        // words stay fully opaque and the motion itself is all there is.
        const nextDuration = getSplashSwapDuration(swapIndex + 1);
        setExiting({ key: swapIndex, word: getSplashWordForSwap(swapIndex), durationMs: nextDuration });
        setSwapIndex((i) => i + 1);
      }, duration);
    } else {
      timer.current = setTimeout(() => setPhase('finishing'), duration + FINAL_HOLD_MS);
    }

    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [skip, phase, swapIndex]);

  useEffect(() => {
    if (phase !== 'finishing') return;
    timer.current = setTimeout(() => {
      markSeen();
      setPhase('done');
      window.dispatchEvent(new Event(SPLASH_DONE_EVENT));
    }, SPLASH_FINAL_FADE_MS);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [phase]);

  if (skip || phase === 'done') return null;

  const currentWord = getSplashWordForSwap(swapIndex);
  const currentDuration = getSplashSwapDuration(swapIndex);

  return (
    <div
      id="intro-splash-root"
      className={`${styles.root} ${phase === 'finishing' ? styles.finishing : ''}`}
      style={{ '--fade-ms': `${SPLASH_FINAL_FADE_MS}ms` } as CSSProperties}
    >
      <div className={styles.textRow}>
        <span>Touch</span>
        <span
          className={styles.wordStage}
          ref={wordStageRef}
          style={{ '--travel-px': `${travelPx}px` } as CSSProperties}
        >
          {/* A hidden, same-weight reference word gives this flex item a
              real text baseline to align against — without it, the box has
              no in-flow content (the words below are all position:absolute)
              and the browser falls back to aligning its bottom edge with
              Touch's baseline, leaving every cycling word sitting visibly
              above "Touch" instead of in line with it. It also gives the
              now-clipped stage its height, which the reel-scroll distance
              above is measured from. */}
          <span className={styles.ghost} aria-hidden="true">
            community
          </span>
          {exiting && (
            <span
              key={exiting.key}
              className={`${styles.word} ${styles.wordOut}`}
              style={{ backgroundImage: `url(${SPLASH_PATTERNS[exiting.word]})`, '--swap-ms': `${exiting.durationMs}ms` } as CSSProperties}
            >
              {exiting.word}
            </span>
          )}
          <span
            key={swapIndex}
            className={`${styles.word} ${styles.wordIn}`}
            style={{ backgroundImage: `url(${SPLASH_PATTERNS[currentWord]})`, '--swap-ms': `${currentDuration}ms` } as CSSProperties}
          >
            {currentWord}
          </span>
        </span>
      </div>
    </div>
  );
}
