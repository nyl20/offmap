import 'server-only';

import type { User } from '@supabase/supabase-js';
import { getMyOrganizer, type OrganizerRow } from '@offmap/db';

import { getServerSupabase } from './supabase/server';

export type OrganizerSession =
  | { ok: true; user: User; organizer: OrganizerRow }
  | { ok: false; status: 401 | 403; error: string };

// The caller is identified by their session cookie; organizer status is read
// from the organizers table (admin-controlled), never from user metadata.
export async function requireApprovedOrganizer(): Promise<OrganizerSession> {
  const supabase = await getServerSupabase();
  const { data } = await supabase.auth.getUser();
  if (!data.user) return { ok: false, status: 401, error: 'Not signed in' };

  const organizer = await getMyOrganizer(supabase, data.user.id);
  if (!organizer || organizer.status !== 'approved') {
    return { ok: false, status: 403, error: 'Your organizer account isn’t approved yet.' };
  }
  return { ok: true, user: data.user, organizer };
}
