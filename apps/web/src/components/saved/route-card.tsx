'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowRightIcon, BicycleIcon, CarIcon, PersonSimpleWalkIcon, TrashIcon } from '@phosphor-icons/react/ssr';

import type { SavedRouteRow } from '@offmap/db';

import { formatDistance, formatDuration } from '@/lib/directions';
import { RouteTrailMap } from './route-trail-map';
import { shortStopLabel } from './saved-filters';
import styles from './route-card.module.css';

const MODE_ICON = {
  driving: <CarIcon weight="bold" size={14} />,
  walking: <PersonSimpleWalkIcon weight="bold" size={14} />,
  cycling: <BicycleIcon weight="bold" size={14} />,
};

const MODE_LABEL = { driving: 'Drive', walking: 'Walk', cycling: 'Bike' };

const savedDateFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

type RouteCardProps = {
  route: SavedRouteRow;
  onDelete: (id: string) => Promise<void>;
};

export function RouteCard({ route, onDelete }: RouteCardProps) {
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const href = `/discover?route=${route.id}`;
  const facts = [
    `${route.stops.length} stops`,
    route.distance_meters != null ? formatDistance(route.distance_meters) : null,
    route.duration_seconds != null ? formatDuration(route.duration_seconds) : null,
  ].filter(Boolean);
  const caption = route.stops[0]?.sublabel ? shortStopLabel(route.stops[0].sublabel) : null;

  async function handleDelete() {
    setDeleting(true);
    try {
      await onDelete(route.id);
    } catch {
      setDeleting(false);
      setConfirming(false);
    }
  }

  return (
    <article className={styles.card}>
      <Link href={href} className={styles.mapLink} aria-label={`Open ${route.name} on the map`}>
        <RouteTrailMap stops={route.stops} caption={caption} />
      </Link>

      <div className={styles.body}>
        <Link href={href} className={styles.name}>
          {route.name}
        </Link>
        <span className={styles.facts}>
          <span className={styles.mode}>
            {MODE_ICON[route.mode]}
            {MODE_LABEL[route.mode]}
          </span>
          {facts.join(' · ')}
        </span>
        <ol className={styles.path} aria-label="Stops">
          {route.stops.map((stop) => (
            <li key={stop.key}>{shortStopLabel(stop.label)}</li>
          ))}
        </ol>
      </div>

      <div className={styles.footer}>
        {confirming ? (
          <>
            <span className={styles.confirmText}>Delete this route?</span>
            <span className={styles.confirmActions}>
              <button type="button" className={styles.ghost} disabled={deleting} onClick={() => setConfirming(false)}>
                Keep
              </button>
              <button type="button" className={styles.danger} disabled={deleting} onClick={handleDelete}>
                {deleting ? 'Deleting…' : 'Delete'}
              </button>
            </span>
          </>
        ) : (
          <>
            <Link href={href} className={styles.open}>
              Open on map <ArrowRightIcon weight="bold" size={13} />
            </Link>
            <span className={styles.footerRight}>
              <span className={styles.date}>Saved {savedDateFormat.format(new Date(route.updated_at))}</span>
              <button
                type="button"
                className={styles.trash}
                onClick={() => setConfirming(true)}
                aria-label={`Delete ${route.name}`}
              >
                <TrashIcon weight="regular" size={15} />
              </button>
            </span>
          </>
        )}
      </div>
    </article>
  );
}
