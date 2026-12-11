'use client';

import { useState } from 'react';
import Link from 'next/link';
import { BicycleIcon, CarIcon, PersonSimpleWalkIcon } from '@phosphor-icons/react/ssr';

import type { SavedRouteRow } from '@offmap/db';

import { formatDistance, formatDuration } from '@/lib/directions';
import styles from './route-card.module.css';

const MODE_ICON = {
  driving: <CarIcon weight="regular" size={18} />,
  walking: <PersonSimpleWalkIcon weight="regular" size={18} />,
  cycling: <BicycleIcon weight="regular" size={18} />,
};

const MODE_LABEL = { driving: 'Drive', walking: 'Walk', cycling: 'Bike' };

function shortLabel(label: string) {
  return label.split(',')[0].trim();
}

type RouteCardProps = {
  route: SavedRouteRow;
  onDelete: (id: string) => Promise<void>;
};

export function RouteCard({ route, onDelete }: RouteCardProps) {
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const first = route.stops[0];
  const last = route.stops[route.stops.length - 1];
  const facts = [
    MODE_LABEL[route.mode],
    `${route.stops.length} stops`,
    route.duration_seconds != null ? formatDuration(route.duration_seconds) : null,
    route.distance_meters != null ? formatDistance(route.distance_meters) : null,
  ].filter(Boolean);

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
      <Link href={`/discover?route=${route.id}`} className={styles.main}>
        <span className={styles.icon}>{MODE_ICON[route.mode]}</span>
        <span className={styles.copy}>
          <span className={styles.name}>{route.name}</span>
          {first && last ? (
            <span className={styles.path}>
              {shortLabel(first.label)} → {shortLabel(last.label)}
            </span>
          ) : null}
          <span className={styles.facts}>{facts.join(' · ')}</span>
        </span>
      </Link>
      <div className={styles.actions}>
        <Link href={`/discover?route=${route.id}`} className={styles.open}>
          Open on map
        </Link>
        {confirming ? (
          <>
            <button type="button" className={styles.danger} disabled={deleting} onClick={handleDelete}>
              {deleting ? 'Deleting…' : 'Delete'}
            </button>
            <button type="button" className={styles.ghost} disabled={deleting} onClick={() => setConfirming(false)}>
              Keep
            </button>
          </>
        ) : (
          <button type="button" className={styles.ghost} onClick={() => setConfirming(true)}>
            Delete
          </button>
        )}
      </div>
    </article>
  );
}
