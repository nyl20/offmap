import type mapboxgl from 'mapbox-gl';

import { getPageZoom } from './page-zoom';

type MapInternals = {
  _updateContainerDimensions?: () => void;
  _containerWidth: number;
  _containerHeight: number;
};

/**
 * Makes a Mapbox map size itself correctly under the page's CSS zoom
 * (globals.css, --page-zoom).
 *
 * Mapbox sizes its canvas from container.getBoundingClientRect(), which
 * under CSS zoom is on-screen px (1.25× the container's CSS size). It
 * corrects for CSS transforms there, but not for zoom, so the canvas came out
 * 1.25× too big and was clipped by the container: the view was off-center,
 * pins (and fitBounds) landed outside the visible part, and the profile map
 * could show an empty corner of the canvas.
 *
 * This wraps that measurement (mapbox-gl 3.x private method; skipped if a
 * future version renames it) to divide by the page zoom, then resizes once.
 * Call right after `new mapboxgl.Map(...)`.
 */
export function adaptMapToPageZoom(map: mapboxgl.Map) {
  const internals = map as unknown as MapInternals;
  const measure = internals._updateContainerDimensions;
  if (typeof measure !== 'function') return;
  internals._updateContainerDimensions = function patched(this: MapInternals) {
    measure.call(this);
    const zoom = getPageZoom();
    if (zoom !== 1) {
      this._containerWidth /= zoom;
      this._containerHeight /= zoom;
    }
  };
  map.resize();
}
