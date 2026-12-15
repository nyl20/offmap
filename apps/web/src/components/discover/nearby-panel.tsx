'use client';

import { useId, useRef, useState } from 'react';
import Link from 'next/link';
import { CheckIcon, MapPinIcon, PlusIcon } from '@phosphor-icons/react/ssr';

import { EmptyState } from '@/components/ui/empty-state';
import { noteMapExit, type RouteStop } from '@/lib/discover-session';
import styles from './nearby-panel.module.css';

export type NearbyPanelItem = {
  id: string;
  href: string;
  icon: React.ReactNode;
  imageUrl?: string | null;
  title: string;
  subtitle: string;
  /** A repeating event's pattern ("Daily · through Jan 4"). */
  repeats?: string;
  // For an event row: its venue as a separate link, when the venue has a
  // page worth opening (a Place, or other things on there). Outside the
  // row's own link because links can't nest.
  venue?: { href: string; name: string; more: number };
  /** Where this row would go as a route stop (absent = no known location). */
  routeStop?: RouteStop;
  /** Agenda heading this row sits under ("Today", "Saturday, Dec 13", "On
   * view"). Rows arrive sorted; a heading shows where the group changes. */
  group?: string;
};

export type DayStripDay = { key: string; weekday: string; day: string; count: number };

const COLLAPSED_COUNT = 10;
// An agenda reads further before "more" — it's sorted by time, not distance.
const AGENDA_COLLAPSED_COUNT = 24;

// Mobile bottom sheet only (desktop shows a fixed side panel) — matches the
// 900px breakpoint in nearby-panel.module.css.
const SHEET_QUERY = '(max-width: 899px)';
// How far a finger has to travel on the sheet's top bar to count as a swipe
// rather than a tap.
const SWIPE_PX = 36;
const TAP_SLOP_PX = 8;

type NearbyPanelProps = {
  icon: React.ReactNode;
  label: string;
  items: NearbyPanelItem[];
  loading: boolean;
  emptyTitle: string;
  emptySubtitle: string;
  onClear?: () => void;
  /** Bump to pop a collapsed sheet back open (e.g. the user tapped a cluster
   *  and needs to see its list). */
  revealSignal?: number;
  /** Set while a route is being planned: rows get a + button. */
  onAddToRoute?: (item: NearbyPanelItem) => void;
  /** Stop keys already in that route (their button shows a check). */
  routeStopKeys?: Set<string>;
  /** Phone only: get out of the way of the route planner's sheet. */
  hiddenOnPhone?: boolean;
  /** Multi-day "When" windows: one chip per day with its count; tapping
   * one narrows the list to that day. */
  dayStrip?: { days: DayStripDay[]; active: string | null; onSelect: (key: string | null) => void };
};

export function NearbyPanel({
  icon,
  label,
  items,
  loading,
  emptyTitle,
  emptySubtitle,
  onClear,
  revealSignal,
  onAddToRoute,
  routeStopKeys,
  hiddenOnPhone = false,
  dayStrip,
}: NearbyPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const agenda = items.some((item) => item.group);
  const visible = expanded ? items : items.slice(0, agenda ? AGENDA_COLLAPSED_COUNT : COLLAPSED_COUNT);
  const hiddenCount = items.length - visible.length;

  // Bottom-sheet hide/show. Collapsing shrinks the list's height (not a
  // transform) on purpose: map-view's ResizeObserver on data-map-obstruction
  // elements then re-pads the camera for the larger uncovered map area.
  const [sheetHidden, setSheetHidden] = useState(false);
  const [dragY, setDragY] = useState(0);
  const dragRef = useRef<{ id: number; startY: number; moved: boolean } | null>(null);
  const suppressClickRef = useRef(false);
  const listId = useId();

  // Reopen when revealSignal changes (state adjusted during render rather
  // than in an effect, so there's no extra hidden-then-shown frame).
  const [seenRevealSignal, setSeenRevealSignal] = useState(revealSignal);
  if (revealSignal !== seenRevealSignal) {
    setSeenRevealSignal(revealSignal);
    setSheetHidden(false);
  }

  function isSheet() {
    return window.matchMedia(SHEET_QUERY).matches;
  }

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!isSheet() || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (isOwnControl(e.target)) return;
    // Browsers don't always fire a click after a drag, so a stale flag from
    // the last swipe must not swallow this new tap.
    suppressClickRef.current = false;
    dragRef.current = { id: e.pointerId, startY: e.clientY, moved: false };
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.id !== e.pointerId) return;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.abs(dy) > TAP_SLOP_PX) {
      drag.moved = true;
      // Captured only once it's really a drag, so a plain tap's click still
      // lands on whatever was tapped.
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    // Follow the finger downward while open; upward / while hidden the
    // sheet just snaps on release.
    if (!sheetHidden) setDragY(Math.max(0, dy));
  }

  function handlePointerEnd(e: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.id !== e.pointerId) return;
    dragRef.current = null;
    setDragY(0);
    if (!drag.moved) return; // a tap — handled by the click handlers
    suppressClickRef.current = true;
    const dy = e.clientY - drag.startY;
    if (dy > SWIPE_PX) setSheetHidden(true);
    else if (dy < -SWIPE_PX) setSheetHidden(false);
  }

  function handleBarClick(e: React.MouseEvent) {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (isOwnControl(e.target)) return;
    if (!isSheet()) return;
    setSheetHidden((h) => !h);
  }

  return (
    <div
      className={`${styles.panel} ${sheetHidden ? styles.sheetHidden : ''} ${dragY ? styles.dragging : ''} ${hiddenOnPhone ? styles.hiddenOnPhone : ''}`}
      style={dragY ? { transform: `translateY(${dragY}px)` } : undefined}
      data-tour="map-nearby"
      data-map-obstruction
    >
      <div
        className={styles.grabBar}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onClick={handleBarClick}
      >
        <button
          type="button"
          className={styles.handle}
          data-sheet-toggle
          aria-expanded={!sheetHidden}
          aria-controls={listId}
          aria-label={sheetHidden ? `Show ${label.toLowerCase()} list` : `Hide ${label.toLowerCase()} list`}
        />
        <div className={styles.head}>
          <h3>
            {icon}
            <span>{label}</span>
          </h3>
          <div className={styles.headActions}>
            {items.length > 0 ? <span className={styles.count}>{items.length}</span> : null}
            {onClear ? (
              <button type="button" className={styles.clear} onClick={onClear}>
                Clear
              </button>
            ) : null}
          </div>
        </div>
      </div>

      <div className={styles.listWrap} id={listId} inert={sheetHidden}>
        <div className={styles.list}>
          {dayStrip && dayStrip.days.length > 1 ? (
            <div className={styles.dayStrip} role="group" aria-label="Pick a day">
              {dayStrip.days.map((d) => {
                const on = dayStrip.active === d.key;
                return (
                  <button
                    key={d.key}
                    type="button"
                    className={`${styles.dayChip} ${on ? styles.dayChipOn : ''} ${d.count === 0 ? styles.dayChipEmpty : ''}`}
                    aria-pressed={on}
                    aria-label={`${d.weekday} ${d.day}: ${d.count} events`}
                    onClick={() => dayStrip.onSelect(on ? null : d.key)}
                  >
                    <span className={styles.dayChipWeekday}>{d.weekday}</span>
                    <span className={styles.dayChipDay}>{d.day}</span>
                    <span className={styles.dayChipCount}>{d.count}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
          {loading ? (
            <EmptyState icon={<MapPinIcon weight="duotone" size={32} />} title="Loading…" />
          ) : items.length === 0 ? (
            <EmptyState icon={<MapPinIcon weight="duotone" size={32} />} title={emptyTitle} subtitle={emptySubtitle} />
          ) : (
            <>
              {visible.map((item, i) => (
                <div key={item.id} className={styles.rowWrap}>
                  {item.group && item.group !== visible[i - 1]?.group ? (
                    <p className={styles.groupHead}>{item.group}</p>
                  ) : null}
                  <div className={styles.rowLine}>
                    <Link href={item.href} className={styles.row} onClick={() => noteMapExit(item.href)}>
                      <RowThumb icon={item.icon} imageUrl={item.imageUrl} />
                      <div className={styles.rowCopy}>
                        <p className={styles.rowTitle}>{item.title}</p>
                        <span className={styles.rowSub}>{item.subtitle}</span>
                        {item.repeats ? <span className={styles.rowRepeats}>{item.repeats}</span> : null}
                      </div>
                    </Link>
                    {onAddToRoute && item.routeStop ? (
                      routeStopKeys?.has(item.routeStop.key) ? (
                        <span className={`${styles.addStop} ${styles.addStopDone}`} aria-label={`${item.title} is in your route`}>
                          <CheckIcon weight="bold" size={16} />
                        </span>
                      ) : (
                        <button
                          type="button"
                          className={styles.addStop}
                          aria-label={`Add ${item.title} to route`}
                          onClick={() => onAddToRoute(item)}
                        >
                          <PlusIcon weight="bold" size={16} />
                        </button>
                      )
                    ) : null}
                  </div>
                  {item.venue ? (
                    <Link href={item.venue.href} className={styles.rowVenue} onClick={() => noteMapExit(item.venue!.href)}>
                      <span className={styles.rowVenueName}>{item.venue.name}</span>
                      {item.venue.more > 0 ? <span className={styles.rowVenueMore}>· {item.venue.more} more here</span> : null}
                    </Link>
                  ) : null}
                </div>
              ))}
              {hiddenCount > 0 ? (
                <button type="button" className={styles.more} onClick={() => setExpanded(true)}>
                  + {hiddenCount} more{agenda ? '' : ' nearby'}
                </button>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// The head's own controls (Clear) keep doing their own thing — they don't
// toggle or drag the sheet.
function isOwnControl(target: EventTarget) {
  return target instanceof Element && target.closest('button:not([data-sheet-toggle])') !== null;
}

function RowThumb({ icon, imageUrl }: { icon: React.ReactNode; imageUrl?: string | null }) {
  const [failed, setFailed] = useState(false);
  if (imageUrl && !failed) {
    return (
      <span className={styles.rowThumb}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={imageUrl} alt="" loading="lazy" onError={() => setFailed(true)} />
      </span>
    );
  }
  return (
    <span className={styles.rowIcon}>
      {icon}
    </span>
  );
}
