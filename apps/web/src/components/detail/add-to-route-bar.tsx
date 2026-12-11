'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { CheckIcon, PlusIcon, RoadHorizonIcon } from '@phosphor-icons/react/ssr';

import { Button } from '@/components/ui/button';
import { addRouteStop, cameFromMap, hideRouteBar, useDiscoverSession, type RouteStop } from '@/lib/discover-session';
import styles from './add-to-route-bar.module.css';

// How far up (px) a swipe has to travel to dismiss rather than snap back.
const DISMISS_DISTANCE = 40;
// Matches the slide-out/collapse transition in the CSS. A timer rather than
// transitionend so reduced-motion (no transition at all) still finishes.
const LEAVE_MS = 260;

// Shown on a venue/event page only while a route is being planned on the
// Discover map (lib/discover-session.ts): adds this place as a stop and
// returns to the map, route intact.
//
// Swiping it up, or tapping the handle at its bottom center, hides it for
// the rest of this browse without ending the route; it comes back once the
// planner is open on the map again.
export function AddToRouteBar({ stop }: { stop: RouteStop | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const { route } = useDiscoverSession();
  const [message, setMessage] = useState<string | null>(null);
  const [dragY, setDragY] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const barRef = useRef<HTMLDivElement | null>(null);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const visible = Boolean(route && stop && !route.barHidden);

  useEffect(() => () => {
    if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
  }, []);

  const dismiss = useCallback(() => {
    if (leaveTimerRef.current) return;
    setLeaving(true);
    leaveTimerRef.current = setTimeout(() => {
      leaveTimerRef.current = null;
      hideRouteBar();
      setLeaving(false);
      setDragY(0);
    }, LEAVE_MS);
  }, []);

  // Native listeners: React's touch handlers are passive, and an upward
  // swipe has to preventDefault() so the page doesn't scroll with it. Only
  // a gesture that starts out mostly upward is claimed — downward drags and
  // sideways ones stay ordinary page scrolling.
  useEffect(() => {
    const bar = barRef.current;
    if (!visible || !bar) return;
    let start: { x: number; y: number } | null = null;
    let claimed: boolean | null = null;
    let lastDy = 0;

    function onStart(e: TouchEvent) {
      if (e.touches.length !== 1) return;
      start = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      claimed = null;
      lastDy = 0;
    }
    function onMove(e: TouchEvent) {
      if (!start || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - start.x;
      const dy = e.touches[0].clientY - start.y;
      if (claimed === null) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        claimed = dy < 0 && Math.abs(dy) > Math.abs(dx);
      }
      if (!claimed) return;
      e.preventDefault();
      lastDy = Math.min(0, dy);
      setDragY(lastDy);
    }
    function onEnd() {
      if (claimed) {
        if (lastDy <= -DISMISS_DISTANCE) dismiss();
        else setDragY(0);
      }
      start = null;
      claimed = null;
    }

    bar.addEventListener('touchstart', onStart, { passive: true });
    bar.addEventListener('touchmove', onMove, { passive: false });
    bar.addEventListener('touchend', onEnd);
    bar.addEventListener('touchcancel', onEnd);
    return () => {
      bar.removeEventListener('touchstart', onStart);
      bar.removeEventListener('touchmove', onMove);
      bar.removeEventListener('touchend', onEnd);
      bar.removeEventListener('touchcancel', onEnd);
    };
  }, [visible, dismiss]);

  if (!route || !stop || !visible) return null;
  const inRoute = route.stops.some((s) => s.key === stop.key);
  const count = route.stops.length;

  function backToMap() {
    if (cameFromMap(pathname)) router.back();
    else router.push('/discover');
  }

  function handleAdd() {
    if (!route || !stop) return;
    const result = addRouteStop(stop, route.market);
    if (result === 'full') {
      setMessage('Your route already has the maximum number of stops.');
      return;
    }
    backToMap();
  }

  const dragging = dragY !== 0 && !leaving;

  return (
    <div className={`${styles.wrap} ${leaving ? styles.wrapLeaving : ''}`}>
      <div className={styles.clip}>
        <div
          ref={barRef}
          className={`${styles.bar} ${leaving ? styles.barLeaving : ''} ${dragging ? styles.barDragging : ''}`}
          style={dragging ? { transform: `translateY(${dragY}px)`, opacity: Math.max(0.3, 1 + dragY / 120) } : undefined}
          role="region"
          aria-label="Route planner"
        >
          <span className={styles.icon}>
            <RoadHorizonIcon weight="bold" size={18} />
          </span>
          <div className={styles.copy}>
            <strong>{route.name ?? 'Planning a route'}</strong>
            <span>{message ?? `${count} ${count === 1 ? 'stop' : 'stops'} so far`}</span>
          </div>
          {inRoute ? (
            <Button variant="secondary" onClick={backToMap}>
              <CheckIcon weight="bold" size={15} /> In route · Back to map
            </Button>
          ) : (
            <Button variant="primary" onClick={handleAdd}>
              <PlusIcon weight="bold" size={15} /> Add to route
            </Button>
          )}
          <button type="button" className={styles.handle} onClick={dismiss} aria-label="Hide route bar" title="Hide">
            <span className={styles.handleBar} />
          </button>
        </div>
      </div>
    </div>
  );
}
