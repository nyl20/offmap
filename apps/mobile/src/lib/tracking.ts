import { trackEventInteraction, type EventInteractionKind } from '@offmap/db';

import { supabase } from './supabase';

// One random id per app launch, so signed-out views/clicks are de-duplicated
// (one per visitor per event per day, enforced in the database). Signed-in
// users are keyed by their user id instead.
const launchId = `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

export function track(eventId: number, kind: EventInteractionKind): void {
  if (!supabase || !Number.isInteger(eventId)) return;
  void trackEventInteraction(supabase, { eventId, kind, sessionId: launchId, ref: 'app' });
}
