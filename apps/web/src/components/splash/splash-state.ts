import { SPLASH_LAST_ACTIVE_KEY, SPLASH_REPLAY_AFTER_MS } from '@offmap/shared';

/** Dispatched on window when the splash finishes, so first-visit tours (and the pull chain) can wait for it. */
export const SPLASH_DONE_EVENT = 'offmap:splash-done';

/** Global SPLASH_INIT_SCRIPT (layout.tsx) leaves its play/skip decision on, before hydration. */
export const SPLASH_DECISION_GLOBAL = '__offmapSplashPlay';

declare global {
  interface Window {
    __offmapSplashPlay?: boolean;
  }
}

// Decided once per page load and shared by every reader (IntroSplash,
// PullChain, TourProvider) so they can't disagree. The inline init script
// decides first (before paint); this only recomputes if that script didn't
// run. Recomputing per call would be wrong: stampActive() below moves the
// timestamp forward on load, which would flip a "play" into a "skip" for
// whoever asked second.
let shouldPlay: boolean | null = null;
let finished = false;

function computeShouldPlay(): boolean {
  try {
    const last = Number(window.localStorage.getItem(SPLASH_LAST_ACTIVE_KEY));
    return !(last > 0 && Date.now() - last < SPLASH_REPLAY_AFTER_MS);
  } catch {
    // Storage disabled: play, matching the inline script's fallback.
    return true;
  }
}

/** Whether this page load plays the splash. */
export function splashShouldPlay(): boolean {
  if (shouldPlay === null) {
    const fromScript = window[SPLASH_DECISION_GLOBAL];
    shouldPlay = typeof fromScript === 'boolean' ? fromScript : computeShouldPlay();
  }
  return shouldPlay;
}

/** Records "the site was just in use", which pushes the next replay out by SPLASH_REPLAY_AFTER_MS. */
export function stampActive() {
  try {
    window.localStorage.setItem(SPLASH_LAST_ACTIVE_KEY, String(Date.now()));
  } catch {
    // Private browsing / storage disabled: splash just replays next visit.
  }
}

let tracking = false;

/**
 * Keeps the last-active timestamp fresh: now, and every time the tab is
 * hidden (switching apps or tabs, locking the phone, closing). Measuring
 * from when the visitor *left* rather than when the splash last played is
 * what keeps a long browsing session from replaying it on the next open.
 */
export function startActivityTracking() {
  if (tracking) return;
  tracking = true;
  stampActive();
  const onHide = () => {
    if (document.visibilityState === 'hidden') stampActive();
  };
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('pagehide', stampActive);
}

export function markSplashFinished() {
  finished = true;
  stampActive();
  window.dispatchEvent(new Event(SPLASH_DONE_EVENT));
}

/** Resolves once the splash is gone (or immediately when it isn't playing this load). */
export function waitForSplash(maxWaitMs: number): Promise<void> {
  return new Promise((resolve) => {
    if (finished || !splashShouldPlay()) {
      resolve();
      return;
    }
    const done = () => {
      window.removeEventListener(SPLASH_DONE_EVENT, done);
      window.clearTimeout(timer);
      resolve();
    };
    window.addEventListener(SPLASH_DONE_EVENT, done);
    const timer = window.setTimeout(done, maxWaitMs);
  });
}
