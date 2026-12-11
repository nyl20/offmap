'use client';

import { useEffect, useState } from 'react';
import { getEventDayCounts } from '@offmap/db';
import { addDays, zonedTime } from '@offmap/shared';

import { getBrowserSupabase } from '@/lib/supabase/client';

// Months already fetched this session, so paging back and forth in the
// picker doesn't refetch. Keyed by market | category | month.
const cache = new Map<string, Map<string, number>>();

/** Citywide events per day for one month — the picker's "busy day" dots.
 * Fails quietly (no dots) if the RPC isn't there yet. */
export function useDayCounts(
  enabled: boolean,
  market: string,
  timeZone: string,
  year: number,
  month0: number,
  category: string | null
): Map<string, number> | null {
  const key = `${market}|${category ?? ''}|${year}-${month0}`;
  const [result, setResult] = useState<{ key: string; counts: Map<string, number> } | null>(null);

  useEffect(() => {
    if (!enabled || cache.has(key)) return;
    let cancelled = false;
    const first = new Date(Date.UTC(year, month0, 1)).toISOString().slice(0, 10);
    const daysInMonth = new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
    getEventDayCounts(getBrowserSupabase(), {
      market,
      from: new Date(zonedTime(first, 0, timeZone)).toISOString(),
      to: new Date(zonedTime(addDays(first, daysInMonth), 0, timeZone)).toISOString(),
      timeZone,
      category,
    })
      .then((counts) => {
        cache.set(key, counts);
        if (!cancelled) setResult({ key, counts });
      })
      .catch((err) => console.warn('event day counts unavailable', err));
    return () => {
      cancelled = true;
    };
  }, [enabled, key, market, timeZone, year, month0, category]);

  return cache.get(key) ?? (result?.key === key ? result.counts : null);
}

/** 0–3: how busy a day is relative to the busiest day of its month. */
export function busyLevel(count: number | undefined, max: number): 0 | 1 | 2 | 3 {
  if (!count || max <= 0) return 0;
  const r = count / max;
  return r > 0.66 ? 3 : r > 0.33 ? 2 : 1;
}
