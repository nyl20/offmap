import type { PlaceStatus, ProfilePlace } from '@/lib/use-profile-activity';

// Marker glyphs as SVG strings rather than Phosphor components — a
// mapboxgl.Marker's element is a plain DOM node built outside React's render
// tree. Both are outline-only ("hollow") on purpose: the pin's fill color
// carries the meaning, the glyph just reinforces it.
export const FLAG_OUTLINE_SVG = `
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="white" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <line x1="5.5" y1="21" x2="5.5" y2="3.5" />
    <path d="M5.5 4.5h12l-2.8 4.25 2.8 4.25h-12" />
  </svg>
`;

export const HEART_OUTLINE_SVG = `
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="white" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 20s-7.5-4.4-7.5-10.1A4.15 4.15 0 0 1 12 7.4a4.15 4.15 0 0 1 7.5 2.5C19.5 15.6 12 20 12 20z" />
  </svg>
`;

// In "All", a place with several statuses still gets exactly one marker —
// the most personal relationship wins: your own photo, then been, then saved.
const ALL_MODE_PRIORITY: PlaceStatus[] = ['shared', 'been', 'saved'];

export function markerStyleFor(place: ProfilePlace, mode: PlaceStatus | 'all'): PlaceStatus {
  if (mode !== 'all') return mode;
  return ALL_MODE_PRIORITY.find((s) => place.statuses.has(s)) ?? 'saved';
}
