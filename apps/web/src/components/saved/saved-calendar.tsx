'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowRightIcon, CaretLeftIcon, CaretRightIcon, CalendarBlankIcon } from '@phosphor-icons/react/ssr';

import {
  WEEKDAY_SHORT,
  addDays,
  dayKey,
  eventDayKeys,
  eventInterval,
  formatDayHeading,
  formatDayKey,
  formatMonthLabel,
  isExhibitionEvent,
  keyParts,
  monthGridKeys,
  weekKeys,
  weekdayOf,
  type OffmapEvent,
} from '@offmap/shared';

import { SegmentedToggle } from '@/components/ui/segmented-toggle';
import type { SavedEvent } from './saved-filters';
import styles from './saved-calendar.module.css';

type View = 'month' | 'week';

const VIEW_ITEMS = [
  { key: 'month', label: 'Month' },
  { key: 'week', label: 'Week' },
];

// Titles a month cell shows before "+N".
const CELL_TITLES = 2;

type DayBucket = { saved: SavedEvent[]; shows: SavedEvent[]; atPlaces: OffmapEvent[] };

type SavedCalendarProps = {
  /** Saved events (already search / neighborhood filtered). */
  events: SavedEvent[];
  /** Not-saved events at saved places ("your spots") — the "something's on there" hint. */
  placeEvents: OffmapEvent[];
  goingIds: Set<number>;
  timeZone: string;
  now: number;
  renderEvent: (event: SavedEvent) => React.ReactNode;
  renderPlaceEvent: (event: OffmapEvent) => React.ReactNode;
};

/** Saved → Calendar: your saved events on a month or week grid, a tapped
 * day's plan underneath, and a way out to the map for days with nothing. */
export function SavedCalendar({ events, placeEvents, goingIds, timeZone, now, renderEvent, renderPlaceEvent }: SavedCalendarProps) {
  const today = dayKey(now, timeZone);
  const [view, setView] = useState<View>('month');
  const [selected, setSelected] = useState(today);
  // The month / week on screen is derived from an anchor day.
  const [anchor, setAnchor] = useState(today);

  const anchorParts = keyParts(anchor);
  const keys = useMemo(
    () => (view === 'month' ? monthGridKeys(anchorParts.year, anchorParts.month0) : weekKeys(anchor).map((key) => ({ key, inMonth: true }))),
    [view, anchor, anchorParts.year, anchorParts.month0]
  );
  const first = keys[0].key;
  const last = keys[keys.length - 1].key;

  const buckets = useMemo(() => {
    const map = new Map<string, DayBucket>();
    const bucket = (key: string) => {
      let b = map.get(key);
      if (!b) {
        b = { saved: [], shows: [], atPlaces: [] };
        map.set(key, b);
      }
      return b;
    };
    // Range covers the visible grid and the selected day (which can sit
    // outside it after paging).
    const lo = selected < first ? selected : first;
    const hi = selected > last ? selected : last;
    for (const event of events) {
      for (const key of eventDayKeys(event, lo, hi, timeZone)) {
        (isExhibitionEvent(event) ? bucket(key).shows : bucket(key).saved).push(event);
      }
    }
    for (const event of placeEvents) {
      if (isExhibitionEvent(event)) continue;
      for (const key of eventDayKeys(event, lo, hi, timeZone)) bucket(key).atPlaces.push(event);
    }
    const byStart = (a: OffmapEvent, b: OffmapEvent) => a.startTime.localeCompare(b.startTime);
    for (const b of map.values()) {
      b.saved.sort(byStart);
      b.atPlaces.sort(byStart);
    }
    return map;
  }, [events, placeEvents, timeZone, first, last, selected]);

  const timeFormat = useMemo(
    () => new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone }),
    [timeZone]
  );
  function timeLabel(event: OffmapEvent, key: string) {
    const iv = eventInterval(event, timeZone);
    if (iv.allDay) return 'All day';
    // Second day onward of something that started earlier.
    if (dayKey(iv.start, timeZone) < key) return 'Cont.';
    return timeFormat.format(new Date(iv.start)).replace(':00', '').replace(' AM', 'a').replace(' PM', 'p');
  }

  function page(delta: number) {
    if (view === 'month') {
      const d = new Date(Date.UTC(anchorParts.year, anchorParts.month0 + delta, 1));
      setAnchor(d.toISOString().slice(0, 10));
    } else {
      setAnchor(addDays(anchor, 7 * delta));
    }
  }

  function goToday() {
    setAnchor(today);
    setSelected(today);
  }

  const title =
    view === 'month'
      ? formatMonthLabel(anchorParts.year, anchorParts.month0)
      : `${formatDayKey(first, { weekday: false })} – ${formatDayKey(last, { weekday: false })}`;

  const day = buckets.get(selected) ?? { saved: [], shows: [], atPlaces: [] };
  const selectedPast = selected < today;
  const dayHeading = formatDayHeading(selected, now, timeZone);

  return (
    <section className={styles.wrap} aria-label="Calendar of your saves">
      <div className={styles.bar}>
        <div className={styles.nav}>
          <button type="button" className={styles.navBtn} onClick={() => page(-1)} aria-label={`Previous ${view}`}>
            <CaretLeftIcon weight="bold" size={14} />
          </button>
          <h2 className={styles.title}>{title}</h2>
          <button type="button" className={styles.navBtn} onClick={() => page(1)} aria-label={`Next ${view}`}>
            <CaretRightIcon weight="bold" size={14} />
          </button>
          <button type="button" className={styles.todayBtn} onClick={goToday}>
            Today
          </button>
        </div>
        <SegmentedToggle items={VIEW_ITEMS} activeKey={view} onChange={(k) => setView(k as View)} size="sm" aria-label="Calendar view" />
      </div>

      {view === 'month' ? (
        <div className={styles.month} role="grid" aria-label={title}>
          {WEEKDAY_SHORT.map((d) => (
            <span key={d} className={styles.weekday} aria-hidden>
              {d}
            </span>
          ))}
          {keys.map(({ key, inMonth }) => {
            const b = buckets.get(key);
            const saved = b?.saved ?? [];
            const extra = saved.length - CELL_TITLES;
            return (
              <button
                key={key}
                type="button"
                className={[
                  styles.cell,
                  inMonth ? '' : styles.outside,
                  key < today ? styles.past : '',
                  key === today ? styles.today : '',
                  key === selected ? styles.selected : '',
                ].join(' ')}
                aria-pressed={key === selected}
                aria-label={`${formatDayKey(key, { long: true })}: ${saved.length} saved${b?.shows.length ? `, ${b.shows.length} on view` : ''}`}
                onClick={() => setSelected(key)}
              >
                <span className={styles.cellDay}>{keyParts(key).day}</span>
                <span className={styles.cellItems}>
                  {saved.slice(0, CELL_TITLES).map((e) => (
                    <span key={e.id} className={`${styles.chip} ${goingIds.has(e.id) ? styles.chipGoing : ''}`}>
                      <span className={styles.chipTime}>{timeLabel(e, key)}</span> {e.title}
                    </span>
                  ))}
                  {extra > 0 ? <span className={styles.more}>+{extra}</span> : null}
                </span>
                <span className={styles.dots} aria-hidden>
                  {saved.slice(0, 4).map((e) => (
                    <span key={e.id} className={`${styles.dot} ${goingIds.has(e.id) ? styles.dotGoing : ''}`} />
                  ))}
                  {b?.atPlaces.length ? <span className={styles.dotPlace} /> : null}
                </span>
                {b?.shows.length ? <span className={styles.showBar} aria-hidden /> : null}
              </button>
            );
          })}
        </div>
      ) : (
        <div className={styles.week}>
          {keys.map(({ key }) => {
            const b = buckets.get(key);
            return (
              <button
                key={key}
                type="button"
                className={[styles.weekCol, key < today ? styles.past : '', key === today ? styles.today : '', key === selected ? styles.selected : ''].join(' ')}
                aria-pressed={key === selected}
                onClick={() => setSelected(key)}
              >
                <span className={styles.weekHead}>
                  <span className={styles.weekDayName}>{WEEKDAY_SHORT[weekdayOf(key)]}</span>
                  <span className={styles.weekDayNum}>{keyParts(key).day}</span>
                </span>
                <span className={styles.weekItems}>
                  {(b?.saved ?? []).map((e) => (
                    <span key={e.id} className={`${styles.block} ${goingIds.has(e.id) ? styles.chipGoing : ''}`}>
                      <span className={styles.chipTime}>{timeLabel(e, key)}</span>
                      <span className={styles.blockTitle}>{e.title}</span>
                    </span>
                  ))}
                  {b?.shows.length ? <span className={styles.blockShow}>{b.shows.length} on view</span> : null}
                  {b?.atPlaces.length ? <span className={styles.blockPlace}>{b.atPlaces.length} at your spots</span> : null}
                  {!b || (b.saved.length === 0 && b.shows.length === 0 && b.atPlaces.length === 0) ? (
                    <span className={styles.blockEmpty}>Free</span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <p className={styles.legend}>
        <span className={styles.dot} /> saved <span className={`${styles.dot} ${styles.dotGoing}`} /> going{' '}
        <span className={styles.dotPlace} /> on at your spots <span className={styles.showBarInline} /> show on view
      </p>

      <div className={styles.dayPanel} aria-live="polite">
        <div className={styles.dayHead}>
          <h3 className={styles.dayTitle}>{dayHeading === formatDayKey(selected, { long: true }) ? dayHeading : `${dayHeading} · ${formatDayKey(selected)}`}</h3>
          {!selectedPast ? (
            <Link href={`/discover?when=${selected}`} className={styles.findMore}>
              <CalendarBlankIcon weight="bold" size={14} />
              {day.saved.length ? 'More that day' : 'Find things to do'}
              <ArrowRightIcon weight="bold" size={12} />
            </Link>
          ) : null}
        </div>

        {day.saved.length === 0 && day.shows.length === 0 && day.atPlaces.length === 0 ? (
          <p className={styles.free}>
            {selectedPast ? 'Nothing saved for this day.' : 'Nothing saved yet — a free day. See what’s on around the city.'}
          </p>
        ) : null}

        {day.saved.length ? <div className={styles.grid}>{day.saved.map(renderEvent)}</div> : null}

        {day.shows.length ? (
          <>
            <p className={styles.subhead}>On view</p>
            <div className={styles.grid}>{day.shows.map(renderEvent)}</div>
          </>
        ) : null}

        {day.atPlaces.length ? (
          <>
            <p className={styles.subhead}>On at your spots</p>
            <div className={styles.grid}>{day.atPlaces.map(renderPlaceEvent)}</div>
          </>
        ) : null}
      </div>
    </section>
  );
}
