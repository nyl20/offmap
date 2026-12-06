'use client';

import { trackEventInteraction, type EventInteractionKind } from '@offmap/db';

import { getBrowserSupabase } from './supabase/client';

const SESSION_KEY = 'offmap:visitor-id';
const REF_KEY = 'offmap:ref';

// A random per-browser id so signed-out views/clicks can be de-duplicated
// (one per visitor per event per day, enforced in the database). Not tied to
// any personal data.
export function getVisitorId(): string | null {
  try {
    let id = window.localStorage.getItem(SESSION_KEY);
    if (!id) {
      id = crypto.randomUUID();
      window.localStorage.setItem(SESSION_KEY, id);
    }
    return id;
  } catch {
    return null;
  }
}

// ?ref=ig / ?ref=qr on an event link says where the visitor came from; kept
// for the rest of the browser session so a later click is credited too.
export function getRef(): string | null {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get('ref');
    if (fromUrl && /^[a-z0-9_-]{1,32}$/i.test(fromUrl)) {
      window.sessionStorage.setItem(REF_KEY, fromUrl.toLowerCase());
      return fromUrl.toLowerCase();
    }
    return window.sessionStorage.getItem(REF_KEY);
  } catch {
    return null;
  }
}

export function track(eventId: number, kind: EventInteractionKind): void {
  void trackEventInteraction(getBrowserSupabase(), {
    eventId,
    kind,
    sessionId: getVisitorId(),
    ref: getRef(),
  });
}
