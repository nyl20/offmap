// Cross-platform product invariant for the first-open "Touch ___" intro
// splash — word order, loop count, storage key, and the swap-timing curve.
// Colors and the exact CSS/Reanimated mechanics are deliberately NOT here;
// they're hand-duplicated per platform like the rest of this codebase's
// visual tokens (see tokens.ts vs globals.css vs apps/mobile theme.ts).
export const SPLASH_WORDS = ['grass', 'art', 'history', 'culture', 'community'] as const;
export type SplashWord = (typeof SPLASH_WORDS)[number];

export const SPLASH_LOOPS = 2;
export const SPLASH_SWAP_COUNT = SPLASH_WORDS.length * SPLASH_LOOPS;

// Session-scoped, not permanent: replays on every fresh app/page open
// (a new browser tab/session, or an app cold start) but not on a plain
// page refresh or a brief background/foreground cycle within the same
// session. See IntroSplash (sessionStorage) and useOnboardingStore
// (plain in-memory, no persistence) for how each platform honors that.
export const SPLASH_SESSION_SEEN_KEY = 'offmap-intro-splash-seen';
// All timing below is 75% of the original values (25% faster overall).
export const SPLASH_FINAL_FADE_MS = 375;

// Word-cycle swap timing is 65% of the values above (a further 35% faster on
// top of the 25% speedup already baked into those values) — 48.75% of the
// original design values overall.
const SWAP_BASE_MS = 439;
const SWAP_STEP_MS = 29;
const SWAP_MIN_MS = 185;

// The cycle plays all 5 words twice (SPLASH_LOOPS). The first pass is slowed
// 15% off the curve below, the second pass 10% — flat multipliers layered on
// top of the continuous decay, so the loop boundary stays a slowdown, not a
// jump (0.15 > 0.10 keeps the sequence strictly decreasing across it).
const FIRST_LOOP_SLOWDOWN = 1.15;
const SECOND_LOOP_SLOWDOWN = 1.1;

// swapIndex is 0-based across all swaps in both loops concatenated — decay
// compounds across the loop boundary (never resets per lap), so the whole
// sequence reads as one continuous acceleration ending on "community".
export function getSplashSwapDuration(swapIndex: number): number {
  const base = Math.max(SWAP_MIN_MS, SWAP_BASE_MS - swapIndex * SWAP_STEP_MS);
  const slowdown = swapIndex < SPLASH_WORDS.length ? FIRST_LOOP_SLOWDOWN : SECOND_LOOP_SLOWDOWN;
  return base * slowdown;
}

export function getSplashWordForSwap(swapIndex: number): SplashWord {
  return SPLASH_WORDS[swapIndex % SPLASH_WORDS.length];
}
