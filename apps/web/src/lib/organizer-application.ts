import type { SupabaseClient } from '@supabase/supabase-js';
import {
  upsertOrganizer,
  upsertOrganizerApplication,
  type OrganizerApplicationInput,
  type OrganizerProfileInput,
} from '@offmap/db';

/**
 * Everything the organizer application collects. At sign-up it's sent as
 * user metadata (options.data.organizer_application) and handle_new_user()
 * files it (supabase/migrations/20261210000000_organizer_signup_application.sql);
 * a signed-in applicant writes it directly with saveOrganizerApplication().
 */
export type OrganizerApplicationPayload = {
  organizer: OrganizerProfileInput;
  application: OrganizerApplicationInput;
};

export async function saveOrganizerApplication(
  supabase: SupabaseClient,
  userId: string,
  payload: OrganizerApplicationPayload,
  { resubmitting = false }: { resubmitting?: boolean } = {}
): Promise<void> {
  await upsertOrganizer(supabase, userId, {
    ...payload.organizer,
    // An owner may only move rejected → pending; the DB trigger enforces
    // that and ignores status on first insert.
    ...(resubmitting ? { status: 'pending' as const } : {}),
  });
  await upsertOrganizerApplication(supabase, userId, payload.application);
}

/**
 * The application a user sent with sign-up, if it's still in their metadata
 * — handle_new_user() removes it once filed, so this is only non-null when
 * filing failed (e.g. the page link was taken in the meantime) or the
 * migration wasn't applied yet. Used to prefill /organizer/apply.
 */
export function applicationFromMetadata(meta: Record<string, unknown> | undefined): OrganizerApplicationPayload | null {
  const raw = meta?.organizer_application;
  if (!raw || typeof raw !== 'object') return null;
  const { organizer, application } = raw as Partial<OrganizerApplicationPayload>;
  if (!organizer || typeof organizer !== 'object' || !application || typeof application !== 'object') return null;
  return { organizer, application };
}

/**
 * Whether nobody else has this page link. Pending organizers are hidden from
 * other users by RLS, so this goes through a security-definer RPC. Errors
 * (e.g. the RPC isn't deployed yet) count as available — the unique
 * constraint still catches a real clash on save.
 */
export async function isOrganizerSlugAvailable(supabase: SupabaseClient, slug: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('organizer_slug_available', {
    p_slug: slug,
  });
  if (error) return true;
  return data !== false;
}
