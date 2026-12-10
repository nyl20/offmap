import type { TourId } from './tours';

// Bump to re-show every tour once after a major redesign.
const TOUR_VERSION = 'v1';

// Same `offmap-*` localStorage convention as theme / market / category
// order. Per-user tours are keyed by user id so a shared browser shows each
// account its own tour.
function key(id: TourId, userId: string | null): string {
  return `offmap-tour:${id}:${TOUR_VERSION}${userId ? `:${userId}` : ''}`;
}

export function hasSeenTour(id: TourId, userId: string | null): boolean {
  try {
    return window.localStorage.getItem(key(id, userId)) === 'seen';
  } catch {
    // Storage disabled: treat as seen so the tour doesn't reappear on every load.
    return true;
  }
}

export function markTourSeen(id: TourId, userId: string | null) {
  try {
    window.localStorage.setItem(key(id, userId), 'seen');
  } catch {
    // Private browsing / storage disabled — nothing to persist.
  }
}
