'use client';

import { CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { SPLASH_FINAL_FADE_MS, SPLASH_SWAP_COUNT, getSplashSwapDuration, getSplashWordForSwap } from '@offmap/shared';
import type { SplashWord } from '@offmap/shared';

import { SPLASH_PATTERNS } from './splash-patterns';
import { markSplashFinished, splashShouldPlay, startActivityTracking } from './splash-state';
import styles from './intro-splash.module.css';

const FINAL_HOLD_MS = 244; // 65% of 375ms (the already-25%-faster value) — a further 35% faster.
const LAST_SWAP_INDEX = SPLASH_SWAP_COUNT - 1;
const FALLBACK_TRAVEL_PX = 48; // used only for the one frame before the real stage height is measured
// Longest the black screen waits for the word patterns before the reel
// starts anyway (words then fall back to plain white, see .word in the CSS).
const PRELOAD_MAX_WAIT_MS = 2500;

// 'loading' is what the server renders: a plain black screen, so a first-time
// visitor never sees the page underneath before the splash mounts. A visitor
// who already saw it this session has it hidden before paint by
// SPLASH_INIT_SCRIPT + globals.css, then unmounted on hydration. Whether
// it plays at all is decided in splash-state.ts (12h-of-inactivity rule).
type Phase = 'loading' | 'playing' | 'finishing' | 'done';

// Each word is painted only by its pattern (background-clip: text), so a word
// whose image hasn't arrived yet is invisible. Wait for all of them first.
function preloadPatterns(): Promise<void> {
  const all = Promise.all(
    Object.values(SPLASH_PATTERNS).map(
      (src) =>
        new Promise<void>((resolve) => {
          const img = new Image();
          img.onload = () => resolve();
          img.onerror = () => resolve();
          img.src = src;
        }),
    ),
  ).then(() => undefined);
  const cap = new Promise<void>((resolve) => setTimeout(resolve, PRELOAD_MAX_WAIT_MS));
  return Promise.race([all, cap]);
}

export { SPLASH_DONE_EVENT } from './splash-state';

export function IntroSplash() {
  const [skip, setSkip] = useState(false);
  const [phase, setPhase] = useState<Phase>('loading');
  const [skippedEarly, setSkippedEarly] = useState(false);
  const [swapIndex, setSwapIndex] = useState(0);
  const [exiting, setExiting] = useState<{ key: number; word: SplashWord; durationMs: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wordStageRef = useRef<HTMLSpanElement>(null);
  const [travelPx, setTravelPx] = useState(FALLBACK_TRAVEL_PX);

  // The scroll distance must exactly match the stage's own clipped height —
  // this is a continuous reel, not a fade: each word has to travel exactly
  // far enough to fully clear the window, no more and no less, or the
  // "strip" look breaks (gaps, or a leftover sliver of the previous word
  // still inside the window at the edge). Depends on `loading`: this markup
  // doesn't exist until the patterns have loaded, so wordStageRef is still
  // null on the first commits — without this dependency the ref never gets
  // measured and travelPx stays stuck at the FALLBACK_TRAVEL_PX guess for
  // the entire splash.
  const loading = phase === 'loading';
  useLayoutEffect(() => {
    const el = wordStageRef.current;
    if (!el) return;
    const measure = () => setTravelPx(el.clientHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [skip, loading]);

  // Layout effect, not a plain effect: it runs before paint. localStorage
  // doesn't exist during SSR, so the server always renders the black
  // 'loading' screen and the seen check has to happen post-mount to avoid a
  // hydration mismatch. A returning visitor never sees that black screen: it
  // is hidden before first paint by SPLASH_INIT_SCRIPT (layout.tsx) +
  // globals.css, and this unmounts it before the next paint — which also
  // covers dev, where Strict Mode's remount clears the data-splash-seen
  // attribute the inline script set (see Next's "preventing flash before
  // hydration" guide).
  useLayoutEffect(() => {
    // Decide first: tracking stamps "active now", which a fresh decision
    // would otherwise read as a reason to skip.
    const play = splashShouldPlay();
    startActivityTracking();
    if (!play) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSkip(true);
      return;
    }
    let cancelled = false;
    preloadPatterns().then(() => {
      // Only from 'loading': a tap during the black preload screen has
      // already moved on to 'finishing', and must not be restarted.
      if (!cancelled) setPhase((p) => (p === 'loading' ? 'playing' : p));
    });
    return () => {
      cancelled = true;
    };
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
      setPhase('done');
      markSplashFinished();
    }, SPLASH_FINAL_FADE_MS);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [phase]);

  // Keyboard equivalent of the tap-to-skip (the splash root is never focused).
  const skippable = !skip && (phase === 'loading' || phase === 'playing');
  useEffect(() => {
    if (!skippable) return;
    const onKey = () => {
      if (phase === 'loading') setSkippedEarly(true);
      setPhase('finishing');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [skippable, phase]);

  if (skip || phase === 'done') return null;

  // Tap anywhere (or press a key) to skip: fades out from wherever the reel
  // is. The swap effect's cleanup cancels the pending word swap when phase
  // leaves 'playing'. The splash keeps pointer-events through the fade, so
  // the skipping tap never lands on the page underneath.
  function skipToEnd() {
    if (phase !== 'loading' && phase !== 'playing') return;
    // Skipped before the reel started: fade the black screen alone rather
    // than flashing the first word in for the length of the fade.
    if (phase === 'loading') setSkippedEarly(true);
    setPhase('finishing');
  }

  const currentWord = getSplashWordForSwap(swapIndex);
  const currentDuration = getSplashSwapDuration(swapIndex);

  return (
    <div
      id="intro-splash-root"
      className={`${styles.root} ${phase === 'finishing' ? styles.finishing : ''}`}
      style={{ '--fade-ms': `${SPLASH_FINAL_FADE_MS}ms` } as CSSProperties}
      onClick={skipToEnd}
      aria-label="Intro: tap to skip"
    >
      {!loading && !skippedEarly && (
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
      )}
    </div>
  );
}
