'use client';

import { CompassIcon } from '@phosphor-icons/react/ssr';

import { useTour } from './tour-provider';
import styles from './tour.module.css';

// Under the Home hero, visible to everyone (signed out included), so the
// welcome tour is always one click away after it's been dismissed.
export function TakeTourLink() {
  const { start } = useTour();
  return (
    <button type="button" className={styles.replayLink} onClick={() => start('welcome')}>
      <CompassIcon size={16} weight="bold" />
      New here? Take the 30-second tour
    </button>
  );
}
