'use client';

import { useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { CheckIcon, PlusIcon, RoadHorizonIcon } from '@phosphor-icons/react/ssr';

import { Button } from '@/components/ui/button';
import { addRouteStop, cameFromMap, useDiscoverSession, type RouteStop } from '@/lib/discover-session';
import styles from './add-to-route-bar.module.css';

// Shown on a venue/event page only while a route is being planned on the
// Discover map (lib/discover-session.ts): adds this place as a stop and
// returns to the map, route intact.
export function AddToRouteBar({ stop }: { stop: RouteStop | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const { route } = useDiscoverSession();
  const [message, setMessage] = useState<string | null>(null);

  if (!route || !stop) return null;
  const inRoute = route.stops.some((s) => s.key === stop.key);
  const count = route.stops.length;

  function backToMap() {
    if (cameFromMap(pathname)) router.back();
    else router.push('/discover');
  }

  function handleAdd() {
    if (!route || !stop) return;
    const result = addRouteStop(stop, route.market);
    if (result === 'full') {
      setMessage('Your route already has the maximum number of stops.');
      return;
    }
    backToMap();
  }

  return (
    <div className={styles.bar} role="region" aria-label="Route planner">
      <span className={styles.icon}>
        <RoadHorizonIcon weight="bold" size={18} />
      </span>
      <div className={styles.copy}>
        <strong>{route.name ?? 'Planning a route'}</strong>
        <span>{message ?? `${count} ${count === 1 ? 'stop' : 'stops'} so far`}</span>
      </div>
      {inRoute ? (
        <Button variant="secondary" onClick={backToMap}>
          <CheckIcon weight="bold" size={15} /> In route · Back to map
        </Button>
      ) : (
        <Button variant="primary" onClick={handleAdd}>
          <PlusIcon weight="bold" size={15} /> Add to route
        </Button>
      )}
    </div>
  );
}
