import { CheckIcon } from '@phosphor-icons/react/ssr';

import styles from './selectable-card.module.css';

type SelectableCardProps = {
  selecting: boolean;
  selected: boolean;
  /** 1-based stop number once picked — shown in the corner like a map pin. */
  order?: number;
  /** Can't be picked (no map location, or the route is full). */
  disabled?: boolean;
  label: string;
  onToggle: () => void;
  children: React.ReactNode;
};

// Wraps an Event/Place card for "plot a route from saves". While picking, a
// full-card button sits over the card so taps pick it instead of following
// its link, with a numbered-pin-style check in the corner.
export function SelectableCard({ selecting, selected, order, disabled = false, label, onToggle, children }: SelectableCardProps) {
  return (
    <div className={`${styles.wrap} ${selecting ? styles.selecting : ''} ${selected ? styles.selected : ''}`}>
      {children}
      {selecting ? (
        <button
          type="button"
          className={styles.cover}
          aria-pressed={selected}
          aria-label={disabled && !selected ? `${label} — can't be added` : `Add ${label} to route`}
          disabled={disabled && !selected}
          onClick={onToggle}
        >
          <span className={styles.check}>{selected ? (order ?? <CheckIcon weight="bold" size={14} />) : null}</span>
        </button>
      ) : null}
    </div>
  );
}
