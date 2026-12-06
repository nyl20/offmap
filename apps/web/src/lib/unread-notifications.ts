'use client';

import { useEffect, useState } from 'react';
import { getUnreadNotificationCount } from '@offmap/db';

import { getBrowserSupabase } from './supabase/client';

const EVENT = 'offmap:notifications-changed';

export function notifyUnreadChanged() {
  window.dispatchEvent(new Event(EVENT));
}

/** Unread count for the header bell; refreshes on navigation and when marked read. */
export function useUnreadNotifications(userId: string | null, pathname: string): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    const load = () =>
      getUnreadNotificationCount(getBrowserSupabase()).then((n) => {
        if (!cancelled) setCount(n);
      });
    load();
    window.addEventListener(EVENT, load);
    return () => {
      cancelled = true;
      window.removeEventListener(EVENT, load);
    };
  }, [userId, pathname]);
  return userId ? count : 0;
}
