'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { EventTimeWindow } from '@offmap/db';
import {
  eventMatchesWhen,
  freshWhen,
  resolveWhenWindow,
  serverWindow,
  whenLabel,
  type TimedEvent,
  type TimeWindow,
  type WhenFilter,
} from '@offmap/shared';

import { setWhen, useDiscoverSession } from './discover-session';
import { useMarketConfig } from './market-context';

// Re-evaluate relative windows ("Now", "Today") every few minutes so a page
// left open doesn't keep showing what already ended.
const TICK_MS = 5 * 60 * 1000;

export function useNow(tickMs = TICK_MS): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), tickMs);
    return () => clearInterval(id);
  }, [tickMs]);
  return now;
}

export type WhenState = {
  when: WhenFilter;
  /** null = any time. */
  window: TimeWindow | null;
  /** The rough window for DB queries (null = any time). */
  server: EventTimeWindow | null;
  /** Stable string for effect deps / request keys. */
  serverKey: string;
  label: string;
  timeZone: string;
  now: number;
  active: boolean;
  matches: (event: TimedEvent) => boolean;
  setWhen: (when: WhenFilter) => void;
};

/** The shared "When" filter (Home + Discover), resolved in the current
 * market's time zone. */
export function useWhen(): WhenState {
  const { filters } = useDiscoverSession();
  const { timezone: timeZone } = useMarketConfig();
  const now = useNow();
  const when = useMemo(() => freshWhen(filters.when, now, timeZone), [filters.when, now, timeZone]);
  const window = useMemo(() => resolveWhenWindow(when, now, timeZone), [when, now, timeZone]);
  const server = useMemo(() => (window ? serverWindow(window) : null), [window]);
  const serverKey = server ? `${server.startsAfter}|${server.endsBefore}` : '';
  const matches = useCallback(
    (event: TimedEvent) => eventMatchesWhen(event, window, when.tod, timeZone),
    [window, when.tod, timeZone]
  );
  // One stable object per change, so callers can depend on it whole.
  return useMemo(
    () => ({
      when,
      window,
      server,
      serverKey,
      label: whenLabel(when, now, timeZone),
      timeZone,
      now,
      active: window != null,
      matches,
      setWhen,
    }),
    [when, window, server, serverKey, now, timeZone, matches]
  );
}
