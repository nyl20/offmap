'use client';

import { useCallback, useState } from 'react';
import { CalendarBlankIcon, CaretDownIcon, XIcon } from '@phosphor-icons/react/ssr';
import { ANY_TIME } from '@offmap/shared';

import { useMarket } from '@/lib/market-context';
import { useWhen } from '@/lib/use-when';
import { WhenPicker } from './when-picker';
import styles from './when-pill.module.css';

type WhenPillProps = {
  /** 'map' = translucent pill over the map; 'page' = on a page background. */
  variant?: 'map' | 'page';
  /** Narrows the picker's busy-day dots to this category. */
  category?: string | null;
  /** What the pill reads while no time is picked (default "Any time"). */
  idleLabel?: string;
};

/** The "When" filter's button: shows the current pick, opens the picker,
 * and has its own × to go back to any time. */
export function WhenPill({ variant = 'map', category = null, idleLabel }: WhenPillProps) {
  const { market } = useMarket();
  const { when, label: whenText, active, timeZone, now, setWhen } = useWhen();
  // Always shows the current pick ("Now", "This weekend · Evening").
  const label = active || !idleLabel ? whenText : idleLabel;
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  return (
    <>
      <span className={`${styles.pill} ${styles[variant]} ${active ? styles.active : ''}`} data-tour="when-filter">
        <button
          type="button"
          className={styles.main}
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          aria-label={`When: ${label}. Change`}
        >
          <CalendarBlankIcon weight={active ? 'fill' : 'regular'} size={14} />
          <span className={styles.label}>{label}</span>
          {active ? null : <CaretDownIcon weight="bold" size={10} />}
        </button>
        {active ? (
          <button type="button" className={styles.clear} onClick={() => setWhen(ANY_TIME)} aria-label="Clear time filter">
            <XIcon weight="bold" size={11} />
          </button>
        ) : null}
      </span>
      <WhenPicker
        open={open}
        onClose={close}
        value={when}
        onApply={setWhen}
        timeZone={timeZone}
        now={now}
        market={market}
        category={category}
      />
    </>
  );
}
