'use client';

import { ANY_TIME, type WhenPreset } from '@offmap/shared';

import { useWhen } from '@/lib/use-when';
import { WhenPill } from '@/components/when/when-pill';
import styles from './when-row.module.css';

const QUICK: { preset: WhenPreset; label: string }[] = [
  { preset: 'now', label: 'Now' },
  { preset: 'today', label: 'Today' },
  { preset: 'tonight', label: 'Tonight' },
  { preset: 'tomorrow', label: 'Tomorrow' },
  { preset: 'weekend', label: 'This weekend' },
];

/** Home's time row: the full picker plus one-tap picks for the usual
 * questions. Same filter as the map's, so it carries over. */
export function WhenRow() {
  const { when, setWhen } = useWhen();
  return (
    <div className={styles.row} role="group" aria-label="When">
      {QUICK.map((q) => {
        const on = when.preset === q.preset;
        return (
          <button
            key={q.preset}
            type="button"
            className={`${styles.chip} ${on ? styles.chipOn : ''}`}
            aria-pressed={on}
            onClick={() => setWhen(on ? ANY_TIME : { preset: q.preset })}
          >
            {q.label}
          </button>
        );
      })}
      <WhenPill variant="page" idleLabel="Pick dates" />
    </div>
  );
}
