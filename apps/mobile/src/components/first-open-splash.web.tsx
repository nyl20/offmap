import { CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { SPLASH_FINAL_FADE_MS, SPLASH_SWAP_COUNT, getSplashSwapDuration, getSplashWordForSwap } from '@offmap/shared';
import type { SplashWord } from '@offmap/shared';
import { useOnboardingStore } from '@/store/use-onboarding-store';

import { SPLASH_PATTERN_SOURCES } from './first-open-splash-patterns';
import styles from './first-open-splash.module.css';

const LAST_SWAP_INDEX = SPLASH_SWAP_COUNT - 1;
const FINAL_HOLD_MS = 375; // 75% of the original 500ms — 25% faster overall.
const FALLBACK_TRAVEL_PX = 48; // used only for the one frame before the real stage height is measured

type Phase = 'playing' | 'finishing' | 'done';
type ExitingWord = { key: number; word: SplashWord; durationMs: number };

// RN-web variant — same pattern as animated-icon.web.tsx: drop to a plain
// CSS module + raw DOM elements, since RN has no equivalent of
// background-clip: text and web never touches the MaskedView-based native
// implementation in first-open-splash.tsx.
export function FirstOpenSplash() {
  const hasSeenIntroSplash = useOnboardingStore((s) => s.hasSeenIntroSplash);
  const markIntroSplashSeen = useOnboardingStore((s) => s.markIntroSplashSeen);

  const [phase, setPhase] = useState<Phase>('playing');
  const [swapIndex, setSwapIndex] = useState(0);
  const [exiting, setExiting] = useState<ExitingWord | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wordStageRef = useRef<HTMLSpanElement>(null);
  const [travelPx, setTravelPx] = useState(FALLBACK_TRAVEL_PX);

  useLayoutEffect(() => {
    const el = wordStageRef.current;
    if (!el) return;
    const measure = () => setTravelPx(el.clientHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (hasSeenIntroSplash || phase !== 'playing') return;

    const duration = getSplashSwapDuration(swapIndex);

    if (swapIndex < LAST_SWAP_INDEX) {
      timer.current = setTimeout(() => {
        // See intro-splash.tsx (apps/web) — the exiting word must share the
        // incoming word's duration so the two halves of this one reel
        // motion stay in lockstep.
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
  }, [hasSeenIntroSplash, phase, swapIndex]);

  useEffect(() => {
    if (phase !== 'finishing') return;
    timer.current = setTimeout(() => {
      markIntroSplashSeen();
      setPhase('done');
    }, SPLASH_FINAL_FADE_MS);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [phase, markIntroSplashSeen]);

  if (hasSeenIntroSplash || phase === 'done') return null;

  const currentWord = getSplashWordForSwap(swapIndex);
  const currentDuration = getSplashSwapDuration(swapIndex);

  return (
    <div
      className={`${styles.overlay} ${phase === 'finishing' ? styles.finishing : ''}`}
      style={{ '--fade-ms': `${SPLASH_FINAL_FADE_MS}ms` } as CSSProperties}
    >
      <div className={styles.textRow}>
        <span>Touch</span>
        <span
          className={styles.wordStage}
          ref={wordStageRef}
          style={{ '--travel-px': `${travelPx}px` } as CSSProperties}
        >
          {/* Gives this flex item a real text baseline to align against —
              see intro-splash.tsx (apps/web) for the full explanation. */}
          <span className={styles.ghost} aria-hidden="true">
            community
          </span>
          {exiting && (
            <span
              key={exiting.key}
              className={`${styles.word} ${styles.wordOut}`}
              style={{ backgroundImage: `url(${SPLASH_PATTERN_SOURCES[exiting.word]})`, '--swap-ms': `${exiting.durationMs}ms` } as CSSProperties}
            >
              {exiting.word}
            </span>
          )}
          <span
            key={swapIndex}
            className={`${styles.word} ${styles.wordIn}`}
            style={{ backgroundImage: `url(${SPLASH_PATTERN_SOURCES[currentWord]})`, '--swap-ms': `${currentDuration}ms` } as CSSProperties}
          >
            {currentWord}
          </span>
        </span>
      </div>
    </div>
  );
}
