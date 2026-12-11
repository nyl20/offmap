'use client';

import { CheckIcon, PlusIcon, XIcon } from '@phosphor-icons/react/ssr';

import { Button } from '@/components/ui/button';
import type { RouteStop } from '@/lib/discover-session';
import styles from './route-stop-card.module.css';

export type RouteCandidate = {
  stop: RouteStop;
  title: string;
  subtitle: string | null;
  /** Detail page for "View details". */
  href: string;
};

type RouteStopCardProps = {
  candidate: RouteCandidate;
  inRoute: boolean;
  onAdd: () => void;
  onViewDetails: () => void;
  onDismiss: () => void;
};

// While a route is being planned, tapping a pin opens this instead of
// jumping straight to the pin's page — the user picks "Add to route" or
// "View details" (the route survives that trip; see lib/discover-session.ts).
export function RouteStopCard({ candidate, inRoute, onAdd, onViewDetails, onDismiss }: RouteStopCardProps) {
  return (
    <div className={styles.card} role="dialog" aria-label={candidate.title}>
      <div className={styles.head}>
        <div className={styles.copy}>
          <p className={styles.title}>{candidate.title}</p>
          {candidate.subtitle ? <p className={styles.subtitle}>{candidate.subtitle}</p> : null}
        </div>
        <button type="button" className={styles.close} aria-label="Close" onClick={onDismiss}>
          <XIcon weight="bold" size={16} />
        </button>
      </div>
      <div className={styles.actions}>
        <Button variant="secondary" block onClick={onViewDetails}>
          View details
        </Button>
        <Button variant="primary" block disabled={inRoute} onClick={onAdd}>
          {inRoute ? (
            <>
              <CheckIcon weight="bold" size={15} /> In route
            </>
          ) : (
            <>
              <PlusIcon weight="bold" size={15} /> Add to route
            </>
          )}
        </Button>
      </div>
    </div>
  );
}
