'use client';

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { CaretLeftIcon, CaretRightIcon, XIcon } from '@phosphor-icons/react/ssr';

import {
  ANY_TIME,
  TIME_OF_DAY,
  WEEKDAY_INITIALS,
  WHEN_PRESETS,
  addDays,
  dayKey,
  daysBetween,
  formatDayKey,
  formatMonthLabel,
  keyParts,
  monthGridKeys,
  whenAllowsTimeOfDay,
  whenLabel,
  type TimeOfDay,
  type WhenFilter,
} from '@offmap/shared';

import { busyLevel, useDayCounts } from './use-day-counts';
import styles from './when-picker.module.css';

// How far ahead the calendar goes, and the longest range you can pick.
const MAX_MONTHS_AHEAD = 6;
const MAX_RANGE_DAYS = 31;

function noopSubscribe() {
  return () => {};
}

type WhenPickerProps = {
  open: boolean;
  onClose: () => void;
  value: WhenFilter;
  onApply: (when: WhenFilter) => void;
  timeZone: string;
  now: number;
  market: string;
  /** Narrows the busy-day dots to the category being browsed. */
  category?: string | null;
};

// Sheet on phones, centered card on wider screens. Portaled to <body> like
// AccountSettingsDrawer so no ancestor (the map overlay's scrolling pill
// row) clips it. Edits a draft; nothing changes until "Show results".
export function WhenPicker({ open, onClose, value, onApply, timeZone, now, market, category = null }: WhenPickerProps) {
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const panelRef = useRef<HTMLDivElement>(null);
  const today = dayKey(now, timeZone);

  const [draft, setDraft] = useState<WhenFilter>(value);
  // First tap of a range, waiting for the second.
  const [anchor, setAnchor] = useState<string | null>(null);
  const [month, setMonth] = useState(() => keyParts(value.preset === 'dates' && value.from ? value.from : today));

  // Re-seed the draft each time the picker opens (state adjusted during
  // render, not in an effect, so the first open frame is already right).
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setDraft(value);
      setAnchor(null);
      setMonth(keyParts(value.preset === 'dates' && value.from ? value.from : today));
    }
  }

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const previouslyFocused = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKey);
      previouslyFocused?.focus?.();
    };
  }, [open, onClose]);

  const counts = useDayCounts(open, market, timeZone, month.year, month.month0, category);
  const cells = useMemo(() => monthGridKeys(month.year, month.month0), [month]);
  const maxCount = useMemo(() => {
    let max = 0;
    for (const { key, inMonth } of cells) if (inMonth) max = Math.max(max, counts?.get(key) ?? 0);
    return max;
  }, [cells, counts]);

  const todayParts = keyParts(today);
  const monthIndex = (month.year - todayParts.year) * 12 + (month.month0 - todayParts.month0);
  const lastKey = addDays(today, MAX_MONTHS_AHEAD * 31);

  function shiftMonth(delta: number) {
    setMonth((m) => {
      const d = new Date(Date.UTC(m.year, m.month0 + delta, 1));
      return { year: d.getUTCFullYear(), month0: d.getUTCMonth(), day: 1 };
    });
  }

  function pickPreset(preset: WhenFilter['preset']) {
    setAnchor(null);
    setDraft((d) => ({ preset, tod: d.tod }));
  }

  function pickDay(key: string) {
    const ranged = draft.preset === 'dates' && draft.from && draft.to && draft.from !== draft.to;
    if (anchor && !ranged && key > anchor && daysBetween(anchor, key) < MAX_RANGE_DAYS) {
      setDraft((d) => ({ ...d, preset: 'dates', from: anchor, to: key }));
      setAnchor(null);
      return;
    }
    setDraft((d) => ({ preset: 'dates', from: key, to: key, tod: d.tod }));
    setAnchor(key);
  }

  function toggleTod(t: TimeOfDay) {
    setDraft((d) => {
      const set = new Set(d.tod ?? []);
      if (set.has(t)) set.delete(t);
      else set.add(t);
      const tod = TIME_OF_DAY.map((x) => x.key).filter((k) => set.has(k));
      return { ...d, tod: tod.length ? tod : undefined };
    });
  }

  function apply() {
    const allowsTod = whenAllowsTimeOfDay(draft);
    onApply(allowsTod ? draft : { ...draft, tod: undefined });
    onClose();
  }

  if (!mounted) return null;

  const rangeFrom = draft.preset === 'dates' ? draft.from : undefined;
  const rangeTo = draft.preset === 'dates' ? (draft.to ?? draft.from) : undefined;
  const todEnabled = whenAllowsTimeOfDay(draft);

  return createPortal(
    <div className={`${styles.root} ${open ? styles.open : ''}`} aria-hidden={!open}>
      <div className={styles.backdrop} onClick={onClose} />
      <div
        ref={panelRef}
        className={styles.panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="when-picker-title"
        tabIndex={-1}
        inert={!open}
      >
        <header className={styles.head}>
          <div>
            <span className={styles.eyebrow}>When</span>
            <h2 className={styles.title} id="when-picker-title">
              {whenLabel(draft, now, timeZone)}
            </h2>
          </div>
          <button type="button" className={styles.close} onClick={onClose} aria-label="Close">
            <XIcon weight="bold" size={16} />
          </button>
        </header>

        <div className={styles.body}>
          <div className={styles.presets} role="group" aria-label="Quick picks">
            <button
              type="button"
              className={`${styles.chip} ${draft.preset === 'any' ? styles.chipOn : ''}`}
              aria-pressed={draft.preset === 'any'}
              onClick={() => pickPreset('any')}
            >
              Any time
            </button>
            {WHEN_PRESETS.map((p) => (
              <button
                key={p.key}
                type="button"
                className={`${styles.chip} ${draft.preset === p.key ? styles.chipOn : ''}`}
                aria-pressed={draft.preset === p.key}
                onClick={() => pickPreset(p.key)}
              >
                {p.label}
              </button>
            ))}
          </div>

          <section className={styles.calendar} aria-label="Pick dates">
            <div className={styles.monthHead}>
              <button
                type="button"
                className={styles.monthNav}
                onClick={() => shiftMonth(-1)}
                disabled={monthIndex <= 0}
                aria-label="Previous month"
              >
                <CaretLeftIcon weight="bold" size={14} />
              </button>
              <span className={styles.monthLabel}>{formatMonthLabel(month.year, month.month0)}</span>
              <button
                type="button"
                className={styles.monthNav}
                onClick={() => shiftMonth(1)}
                disabled={monthIndex >= MAX_MONTHS_AHEAD}
                aria-label="Next month"
              >
                <CaretRightIcon weight="bold" size={14} />
              </button>
            </div>
            <div className={styles.grid} role="grid">
              {WEEKDAY_INITIALS.map((d, i) => (
                <span key={i} className={styles.weekday} aria-hidden>
                  {d}
                </span>
              ))}
              {cells.map(({ key, inMonth }) => {
                if (!inMonth) return <span key={key} className={styles.blank} />;
                const disabled = key < today || key > lastKey;
                const isStart = key === rangeFrom;
                const isEnd = key === rangeTo;
                const inRange = rangeFrom != null && rangeTo != null && key > rangeFrom && key < rangeTo;
                const level = busyLevel(counts?.get(key), maxCount);
                const count = counts?.get(key);
                return (
                  <button
                    key={key}
                    type="button"
                    disabled={disabled}
                    className={[
                      styles.day,
                      key === today ? styles.today : '',
                      isStart || isEnd ? styles.picked : '',
                      inRange ? styles.inRange : '',
                      isStart && rangeTo !== rangeFrom ? styles.rangeStart : '',
                      isEnd && rangeTo !== rangeFrom ? styles.rangeEnd : '',
                    ].join(' ')}
                    aria-pressed={isStart || isEnd || inRange}
                    aria-label={`${formatDayKey(key, { long: true })}${count ? `, ${count} events` : ''}`}
                    onClick={() => pickDay(key)}
                  >
                    <span>{keyParts(key).day}</span>
                    <span className={`${styles.busy} ${styles[`busy${level}`]}`} aria-hidden />
                  </button>
                );
              })}
            </div>
            <p className={styles.hint}>
              {anchor ? 'Tap another day to make it a range.' : 'Tap a day — or two for a range.'}
              {counts ? <span className={styles.legend}> Bars show how busy the city is.</span> : null}
            </p>
          </section>

          <section className={styles.tod} aria-label="Time of day">
            <p className={styles.sectionLabel}>
              Time of day
              {!todEnabled ? <span className={styles.sectionNote}> · set by “{whenLabel({ ...draft, tod: undefined }, now, timeZone)}”</span> : null}
            </p>
            <div className={styles.todRow}>
              {TIME_OF_DAY.map((t) => {
                const on = todEnabled && (draft.tod ?? []).includes(t.key);
                return (
                  <button
                    key={t.key}
                    type="button"
                    disabled={!todEnabled}
                    className={`${styles.todChip} ${on ? styles.chipOn : ''}`}
                    aria-pressed={on}
                    onClick={() => toggleTod(t.key)}
                  >
                    <span>{t.label}</span>
                    <small>{t.hint}</small>
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        <footer className={styles.foot}>
          <button
            type="button"
            className={styles.reset}
            onClick={() => {
              setDraft(ANY_TIME);
              setAnchor(null);
            }}
          >
            Reset
          </button>
          <button type="button" className={styles.apply} onClick={apply}>
            Show results
          </button>
        </footer>
      </div>
    </div>,
    document.body
  );
}
