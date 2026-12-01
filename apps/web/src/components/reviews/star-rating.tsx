'use client';

import { StarIcon } from '@phosphor-icons/react/ssr';

import styles from './star-rating.module.css';

type StarRatingProps = {
  value: number;
  onChange?: (value: number) => void;
  size?: number;
  /** e.g. "4.3 (12)" next to the stars — only meaningful in read-only mode. */
  label?: string;
};

// Whole-star display only (no half-star fill) — a close-enough
// approximation of a fractional average for v1, not a precision rating
// widget.
export function StarRating({ value, onChange, size = 16, label }: StarRatingProps) {
  const interactive = Boolean(onChange);
  const filledCount = Math.round(value);

  return (
    <span
      className={styles.row}
      role={interactive ? 'radiogroup' : undefined}
      aria-label={interactive ? 'Rating' : `Rated ${value} out of 5`}
    >
      {[1, 2, 3, 4, 5].map((star) => (
        <button
          key={star}
          type="button"
          className={styles.star}
          disabled={!interactive}
          aria-label={`${star} star${star === 1 ? '' : 's'}`}
          onClick={() => onChange?.(star)}
        >
          <StarIcon weight={star <= filledCount ? 'fill' : 'regular'} size={size} />
        </button>
      ))}
      {label ? <span className={styles.meta}>{label}</span> : null}
    </span>
  );
}
