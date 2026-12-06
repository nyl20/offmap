'use client';

import { useEffect } from 'react';
import { markAllNotificationsRead } from '@offmap/db';

import { getBrowserSupabase } from '@/lib/supabase/client';
import { notifyUnreadChanged } from '@/lib/unread-notifications';

/** Opening /notifications marks everything read (the list still shows which were new this time). */
export function MarkNotificationsRead() {
  useEffect(() => {
    markAllNotificationsRead(getBrowserSupabase())
      .then(() => notifyUnreadChanged())
      .catch(() => {});
  }, []);
  return null;
}
