'use client';

import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

import { getPageZoom } from '@/lib/page-zoom';

import type { TourDef } from './tours';
import styles from './tour.module.css';

// Breathing room between the target and the spotlight's edge.
const SPOT_PAD = 8;
// Gap between the spotlight and the popover, and the popover's minimum
// distance from the viewport edges.
const GAP = 14;
const MARGIN = 12;
// Matches the header's 640px breakpoint: at or below it the popover docks
// full-width at the top or bottom instead of floating beside the target.
const DOCK_MAX_WIDTH = 640;
// How long a step waits for a late-rendering target before it's skipped.
const TARGET_WAIT_MS = 1500;
// Spotlight/popover glide between steps; off otherwise, so they track
// scrolling exactly instead of trailing behind.
const MOVE_MS = 360;

type Rect = { top: number; left: number; width: number; height: number };
type Layout = { spot: Rect | null; pop: { top: number; left: number } | null };

type TourOverlayProps = {
  tour: TourDef;
  index: number;
  onNext: () => void;
  onBack: () => void;
  onClose: () => void;
  onMissing: () => void;
  onCta: (href: string) => void;
};

function noopSubscribe() {
  return () => {};
}

function isVisible(el: Element): boolean {
  if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
    return false;
  }
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

// The layout viewport that position: fixed resolves against. Not
// window.innerWidth/innerHeight: on mobile, any horizontal overflow inflates
// those (the page zooms out to fit), which would dock the popover off-screen.
// Everything here is converted to CSS px, the units the spotlight and popover
// styles are written in: under the page zoom (lib/page-zoom.ts) clientWidth
// and getBoundingClientRect() report on-screen px.
function viewportSize() {
  const root = document.documentElement;
  const zoom = getPageZoom();
  return { vw: root.clientWidth / zoom, vh: root.clientHeight / zoom };
}

function cssRect(el: Element) {
  const r = el.getBoundingClientRect();
  const zoom = getPageZoom();
  return { top: r.top / zoom, left: r.left / zoom, bottom: r.bottom / zoom, right: r.right / zoom, height: r.height / zoom };
}

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// Bring the target into view: centered when it fits, otherwise its top just
// under the sticky header. Only scrolls when the target isn't already fully
// visible, so steps in the header or on the fixed-height map don't jump.
function scrollIntoViewIfNeeded(el: Element) {
  const r = cssRect(el);
  const { vh } = viewportSize();
  const header = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--header-height')) || 72;
  if (r.top >= header && r.bottom <= vh - MARGIN) return;
  const fits = r.height < vh - header - 2 * GAP - 160;
  const offset = fits ? (vh + header - r.height) / 2 : header + GAP;
  // scrollY is on-screen px, so the CSS-px distance is scaled back up.
  window.scrollTo({ top: window.scrollY + (r.top - offset) * getPageZoom(), behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
}

function spotlightRect(el: Element, vw: number, vh: number): Rect {
  const r = cssRect(el);
  // Clipped to the viewport so a target taller than the screen still gets a
  // visible edge on every side.
  const top = Math.max(r.top - SPOT_PAD, 4);
  const left = Math.max(r.left - SPOT_PAD, 4);
  const bottom = Math.min(r.bottom + SPOT_PAD, vh - 4);
  const right = Math.min(r.right + SPOT_PAD, vw - 4);
  return { top, left, width: Math.max(right - left, 0), height: Math.max(bottom - top, 0) };
}

function placePopover(spot: Rect | null, pw: number, ph: number, vw: number, vh: number) {
  const clampLeft = (x: number) => Math.min(Math.max(x, MARGIN), Math.max(vw - pw - MARGIN, MARGIN));
  const clampTop = (y: number) => Math.min(Math.max(y, MARGIN), Math.max(vh - ph - MARGIN, MARGIN));
  if (!spot) return { top: clampTop((vh - ph) / 2), left: clampLeft((vw - pw) / 2) };

  const centeredLeft = clampLeft(spot.left + spot.width / 2 - pw / 2);
  if (vw <= DOCK_MAX_WIDTH) {
    const targetInLowerHalf = spot.top + spot.height / 2 > vh * 0.55;
    return { top: targetInLowerHalf ? MARGIN : vh - ph - MARGIN, left: centeredLeft };
  }

  const spotBottom = spot.top + spot.height;
  const spotRight = spot.left + spot.width;
  if (vh - spotBottom >= ph + GAP + MARGIN) return { top: spotBottom + GAP, left: centeredLeft };
  if (spot.top >= ph + GAP + MARGIN) return { top: spot.top - GAP - ph, left: centeredLeft };
  const besideTop = clampTop(spot.top + spot.height / 2 - ph / 2);
  if (vw - spotRight >= pw + GAP + MARGIN) return { top: besideTop, left: spotRight + GAP };
  if (spot.left >= pw + GAP + MARGIN) return { top: besideTop, left: spot.left - GAP - pw };
  // Nowhere clear (a target nearly the size of the screen): overlap its lower edge.
  return { top: vh - ph - MARGIN, left: clampLeft(vw - pw - MARGIN * 2) };
}

function round(rect: Rect | null): Rect | null {
  return rect && { top: Math.round(rect.top), left: Math.round(rect.left), width: Math.round(rect.width), height: Math.round(rect.height) };
}

// Steps whose target is on screen right now (plus untargeted cards and the
// current step) — so "2 of 5" counts what this visitor will actually see,
// not steps skipped at their breakpoint.
function visibleProgress(tour: TourDef, index: number) {
  let total = 0;
  let position = 0;
  tour.steps.forEach((step, i) => {
    const shown = i === index || !step.target || Array.from(document.querySelectorAll(step.target)).some(isVisible);
    if (!shown) return;
    total += 1;
    if (i <= index) position += 1;
  });
  return { position, total };
}

export function TourOverlay({ tour, index, onNext, onBack, onClose, onMissing, onCta }: TourOverlayProps) {
  const mounted = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false
  );
  const titleId = useId();
  const bodyId = useId();
  const popRef = useRef<HTMLDivElement>(null);
  const targetRef = useRef<Element | null>(null);
  const callbacksRef = useRef({ onNext, onBack, onClose, onMissing });
  useEffect(() => {
    callbacksRef.current = { onNext, onBack, onClose, onMissing };
  });

  // Which step's target has been found — the popover only shows once this
  // catches up with `index`, so it never flashes a step's copy beside the
  // previous step's spotlight.
  const [shown, setShown] = useState<{ index: number; position: number; total: number } | null>(null);
  const [moving, setMoving] = useState(false);
  const [layout, setLayout] = useState<Layout>({ spot: null, pop: null });

  const step = tour.steps[index];

  // Resolve the step's target, waiting briefly for late renders.
  useEffect(() => {
    let raf = 0;
    let moveTimer = 0;
    const startedAt = performance.now();
    const reveal = (el: Element | null) => {
      targetRef.current = el;
      setShown({ index, ...visibleProgress(tour, index) });
      if (!prefersReducedMotion()) {
        setMoving(true);
        moveTimer = window.setTimeout(() => setMoving(false), MOVE_MS + 40);
      }
    };
    const find = () => {
      if (!step.target) {
        reveal(null);
        return;
      }
      const el = Array.from(document.querySelectorAll(step.target)).find(isVisible);
      if (el) {
        scrollIntoViewIfNeeded(el);
        reveal(el);
        return;
      }
      if (performance.now() - startedAt > TARGET_WAIT_MS) {
        callbacksRef.current.onMissing();
        return;
      }
      raf = requestAnimationFrame(find);
    };
    raf = requestAnimationFrame(find);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(moveTimer);
    };
  }, [tour, index, step.target]);

  // Track the target every frame: covers scrolling, resizing, rails
  // loading in, the bottom sheet / side panel swap on Discover, etc.
  useEffect(() => {
    let raf = 0;
    let last = '';
    const loop = () => {
      const { vw, vh } = viewportSize();
      const el = targetRef.current;
      const spot = round(el && el.isConnected ? spotlightRect(el, vw, vh) : null);
      const pop = popRef.current;
      const placed = pop ? placePopover(spot, pop.offsetWidth, pop.offsetHeight, vw, vh) : null;
      const next: Layout = { spot, pop: placed && { top: Math.round(placed.top), left: Math.round(placed.left) } };
      const signature = JSON.stringify(next);
      if (signature !== last) {
        last = signature;
        setLayout(next);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Focus moves into the tour and comes back to where it was afterwards.
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    return () => previouslyFocused?.focus?.({ preventScroll: true });
  }, []);

  const ready = shown?.index === index;
  useEffect(() => {
    if (ready) popRef.current?.focus({ preventScroll: true });
  }, [ready, index]);

  // Keyboard: Esc closes, ←/→ step, Tab stays inside the popover. Capture
  // phase so the map and other page handlers never see these keys.
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      const { onNext: next, onBack: back, onClose: close } = callbacksRef.current;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        event.stopPropagation();
        next();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        event.stopPropagation();
        back();
      } else if (event.key === 'Tab') {
        const pop = popRef.current;
        if (!pop) return;
        const focusables = Array.from(pop.querySelectorAll<HTMLElement>('button:not([disabled])'));
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const current = document.activeElement;
        if (!pop.contains(current)) {
          event.preventDefault();
          first.focus();
        } else if (event.shiftKey && (current === first || current === pop)) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && current === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, []);

  if (!mounted) return null;

  const isFirst = index === 0;
  const isLast = shown != null && shown.position === shown.total;
  const isIntro = isFirst && tour.intro;
  const touch = window.matchMedia('(hover: none)').matches;
  const body = touch && step.touchBody ? step.touchBody : step.body;
  const total = shown?.total ?? tour.steps.length;
  const position = shown?.position ?? index + 1;

  const { vw, vh } = viewportSize();
  // Untargeted steps shrink the cutout to a point at the center, so the
  // whole page dims and the next step's spotlight grows out of the middle.
  const spot = layout.spot ?? { top: vh / 2, left: vw / 2, width: 0, height: 0 };

  function handlePrimary() {
    if (isLast && tour.finalCta) onCta(tour.finalCta.href);
    else if (isLast) onClose();
    else onNext();
  }

  const primaryLabel = isIntro ? 'Show me' : isLast ? (tour.finalCta?.label ?? 'Done') : 'Next';

  return createPortal(
    <div className={`${styles.root} ${moving ? styles.moving : ''}`}>
      {/* Swallows clicks so a stray tap can't navigate away mid-tour. */}
      <div className={styles.blocker} aria-hidden="true" />
      <div
        className={`${styles.spotlight} ${layout.spot ? '' : styles.spotlightEmpty}`}
        style={{ top: spot.top, left: spot.left, width: spot.width, height: spot.height }}
        aria-hidden="true"
      />
      <div
        ref={popRef}
        className={`${styles.popover} ${ready && layout.pop ? styles.popoverVisible : ''}`}
        style={layout.pop ? { top: layout.pop.top, left: layout.pop.left } : undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
      >
        <div key={index} className={styles.content}>
          <div className={styles.topRow}>
            <div className={styles.dots} aria-hidden="true">
              {Array.from({ length: total }, (_, i) => (
                <span key={i} className={`${styles.dot} ${i + 1 === position ? styles.dotActive : ''} ${i + 1 < position ? styles.dotDone : ''}`} />
              ))}
            </div>
            <span className={styles.counter}>
              <span className={styles.srOnly}>Step </span>
              {position} of {total}
            </span>
          </div>
          <h2 className={styles.title} id={titleId}>
            {step.title}
          </h2>
          <p className={styles.body} id={bodyId}>
            {body}
          </p>
          <div className={styles.actions}>
            {isIntro ? (
              <button type="button" className={styles.textButton} onClick={onClose}>
                Not now
              </button>
            ) : isLast && tour.finalCta ? (
              <button type="button" className={styles.textButton} onClick={onClose}>
                Done
              </button>
            ) : isLast ? (
              <span />
            ) : (
              <button type="button" className={styles.textButton} onClick={onClose}>
                Skip tour
              </button>
            )}
            <div className={styles.navButtons}>
              {/* No Back onto an intro card: "Show me" again would be a dead end. */}
              {position > (tour.intro ? 2 : 1) ? (
                <button type="button" className={styles.secondaryButton} onClick={onBack}>
                  Back
                </button>
              ) : null}
              <button type="button" className={styles.primaryButton} onClick={handlePrimary}>
                {primaryLabel}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
