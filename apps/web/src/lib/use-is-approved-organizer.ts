'use client';

import { useEffect, useState } from 'react';
import { getMyOrganizer } from '@offmap/db';

import { getBrowserSupabase } from '@/lib/supabase/client';

// Whether the signed-in user is an approved organizer (organizers.status is
// admin-controlled). Used by the header to swap Suggest for the dashboard
// tab, and by Settings to offer the organizer tour replay.
export function useIsApprovedOrganizer(userId: string | null): boolean {
  const [approvedFor, setApprovedFor] = useState<string | null>(null);
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    getMyOrganizer(getBrowserSupabase(), userId)
      .then((o) => {
        if (!cancelled) setApprovedFor(o?.status === 'approved' ? userId : null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [userId]);
  return userId != null && approvedFor === userId;
}
