'use client';

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';

import { SPLASH_SESSION_SEEN_KEY } from '@offmap/shared';

import { SPLASH_DONE_EVENT } from '@/components/splash/intro-splash';
import { useAuth } from '@/lib/auth-context';
import { TourOverlay } from './tour-overlay';
import { hasSeenTour, markTourSeen } from './tour-storage';
import { isTourId, TOURS, type TourId } from './tours';

/** Fired when a tour starts, so open surfaces (the settings drawer) can close. */
export const TOUR_START_EVENT = 'offmap:tour-start';

// Pause after the splash / page load before an automatic tour, so the page
// has visibly settled and the tour doesn't feel like part of the load.
const AUTO_START_DELAY_MS = 600;
// After navigating to a tour's page, give the new route a beat to render its
// anchors before the overlay starts looking for them.
const NAV_SETTLE_MS = 350;
// The splash normally finishes in a few seconds; never wait on it forever.
const SPLASH_WAIT_MAX_MS = 15000;

type ActiveTour = { id: TourId; index: number; dir: 1 | -1 };

type TourContextValue = {
  /** Start a tour now (navigating to its page first if needed). */
  start: (id: TourId, options?: { auto?: boolean }) => void;
  activeTourId: TourId | null;
};

const TourContext = createContext<TourContextValue>({ start: () => {}, activeTourId: null });

function waitForSplash(): Promise<void> {
  return new Promise((resolve) => {
    let seen = false;
    try {
      seen = window.sessionStorage.getItem(SPLASH_SESSION_SEEN_KEY) === 'true';
    } catch {
      // Storage disabled — fall through to the event / timeout.
    }
    if (seen) {
      resolve();
      return;
    }
    const done = () => {
      window.removeEventListener(SPLASH_DONE_EVENT, done);
      window.clearTimeout(timer);
      resolve();
    };
    window.addEventListener(SPLASH_DONE_EVENT, done);
    const timer = window.setTimeout(done, SPLASH_WAIT_MAX_MS);
  });
}

export function TourProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { user, loading } = useAuth();
  const userId = user?.id ?? null;

  const [active, setActive] = useState<ActiveTour | null>(null);
  const [pending, setPending] = useState<TourId | null>(null);
  // Read by `start` for auto-starts without making it re-create (and
  // re-trigger every useAutoTour effect) on each step change.
  const activeRef = useRef(active);
  const pendingRef = useRef(pending);
  useLayoutEffect(() => {
    activeRef.current = active;
    pendingRef.current = pending;
  });

  // Leaving the tour's page (browser back, a link in the header) ends it —
  // adjusted during render rather than in an effect, per React's "adjusting
  // state when a prop changes" pattern.
  if (active && pathname !== TOURS[active.id].route) setActive(null);

  const begin = useCallback(
    (id: TourId) => {
      // Marked on start, not on finish: someone who reloads or wanders off
      // mid-tour has seen it, and shouldn't have it pop up again.
      markTourSeen(id, TOURS[id].perUser ? userId : null);
      window.dispatchEvent(new Event(TOUR_START_EVENT));
      setActive({ id, index: 0, dir: 1 });
    },
    [userId]
  );

  const start = useCallback(
    (id: TourId, options?: { auto?: boolean }) => {
      if (options?.auto && (activeRef.current || pendingRef.current)) return;
      if (TOURS[id].perUser && !userId) return;
      setActive(null);
      setPending(id);
      if (pathname !== TOURS[id].route) router.push(TOURS[id].route);
    },
    [pathname, router, userId]
  );

  useEffect(() => {
    if (!pending || pathname !== TOURS[pending].route) return;
    const timer = window.setTimeout(() => {
      setPending(null);
      begin(pending);
    }, NAV_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [pending, pathname, begin]);

  // ?tour=<id> deep link (QA, sharing, "how do I…" answers). Stripped from
  // the URL right away so a reload or a copied link doesn't re-trigger it.
  const deepLinkRef = useRef<TourId | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const requested = params.get('tour');
    if (!isTourId(requested)) return;
    params.delete('tour');
    const query = params.toString();
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
    deepLinkRef.current = requested;
  }, [pathname]);
  useEffect(() => {
    const id = deepLinkRef.current;
    if (loading || !id) return;
    deepLinkRef.current = null;
    let cancelled = false;
    void waitForSplash().then(() => {
      if (!cancelled) start(id);
    });
    return () => {
      cancelled = true;
    };
  }, [loading, pathname, start]);

  const finish = useCallback(() => setActive(null), []);

  const next = useCallback(() => {
    setActive((a) => {
      if (!a) return a;
      if (a.index + 1 >= TOURS[a.id].steps.length) return null;
      return { ...a, index: a.index + 1, dir: 1 };
    });
  }, []);

  const back = useCallback(() => {
    setActive((a) => (a && a.index > 0 ? { ...a, index: a.index - 1, dir: -1 } : a));
  }, []);

  // A step whose target isn't on screen (hidden at this breakpoint, not
  // rendered for this account) is passed over in the direction of travel.
  // Backing into a missing first step turns around instead of dead-ending.
  const skipMissing = useCallback(() => {
    setActive((a) => {
      if (!a) return a;
      const index = a.index + a.dir;
      if (index < 0) return { ...a, index: a.index + 1, dir: 1 };
      if (index >= TOURS[a.id].steps.length) return null;
      return { ...a, index };
    });
  }, []);

  const finishWithCta = useCallback(
    (href: string) => {
      setActive(null);
      router.push(href);
    },
    [router]
  );

  const value = useMemo<TourContextValue>(() => ({ start, activeTourId: active?.id ?? null }), [start, active?.id]);

  return (
    <TourContext.Provider value={value}>
      {children}
      {active ? (
        <TourOverlay
          tour={TOURS[active.id]}
          index={active.index}
          onNext={next}
          onBack={back}
          onClose={finish}
          onMissing={skipMissing}
          onCta={finishWithCta}
        />
      ) : null}
    </TourContext.Provider>
  );
}

export function useTour(): TourContextValue {
  return useContext(TourContext);
}

/**
 * Starts `id` once — the first time this page is visited (per browser, or
 * per account for member/organizer tours) — after the intro splash.
 */
export function useAutoTour(id: TourId, enabled = true) {
  const { start } = useTour();
  const { user, loading } = useAuth();
  const userId = user?.id ?? null;

  useEffect(() => {
    if (!enabled || loading) return;
    const def = TOURS[id];
    if (def.perUser && !userId) return;
    if (hasSeenTour(id, def.perUser ? userId : null)) return;
    let cancelled = false;
    let timer: number | undefined;
    void waitForSplash().then(() => {
      if (cancelled) return;
      timer = window.setTimeout(() => start(id, { auto: true }), AUTO_START_DELAY_MS);
    });
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [id, enabled, loading, userId, start]);
}
