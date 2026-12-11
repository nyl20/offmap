import { useId } from 'react';

import type { SavedRouteStop } from '@offmap/db';

import styles from './route-trail-map.module.css';

const W = 320;
const H = 200;
const PAD = 30;
// Below this span (in projected degrees, ~50 m) the points are treated as
// one spot, so a route with near-identical stops doesn't divide by ~zero.
const MIN_SPAN = 0.0005;

type Point = { x: number; y: number };

/** Projects stops into the box: equirectangular with a cos(lat) x-scale so
 * a block looks like a block, fit to the padded area with aspect kept. */
function project(stops: SavedRouteStop[]): Point[] {
  const meanLat = stops.reduce((sum, s) => sum + s.lat, 0) / stops.length;
  const kx = Math.cos((meanLat * Math.PI) / 180);
  const raw = stops.map((s) => ({ x: s.lng * kx, y: -s.lat }));
  const xs = raw.map((p) => p.x);
  const ys = raw.map((p) => p.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const spanX = Math.max(Math.max(...xs) - minX, MIN_SPAN);
  const spanY = Math.max(Math.max(...ys) - minY, MIN_SPAN);
  const scale = Math.min((W - PAD * 2) / spanX, (H - PAD * 2) / spanY);
  const offX = (W - spanX * scale) / 2;
  const offY = (H - spanY * scale) / 2;
  return raw.map((p) => ({ x: offX + (p.x - minX) * scale, y: offY + (p.y - minY) * scale }));
}

function fmt(n: number) {
  return n.toFixed(1);
}

/** A smooth path through every point (Catmull-Rom as cubic Béziers). Two
 * points get a gentle bow instead of a ruler-straight line. */
function trailPath(points: Point[]): string {
  if (points.length < 2) return '';
  const [a, b] = points;
  if (points.length === 2) {
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const bow = 0.18;
    return `M${fmt(a.x)},${fmt(a.y)} Q${fmt(mx - dy * bow)},${fmt(my + dx * bow)} ${fmt(b.x)},${fmt(b.y)}`;
  }
  let d = `M${fmt(a.x)},${fmt(a.y)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] ?? points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] ?? p2;
    const c1 = { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 };
    const c2 = { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 };
    d += ` C${fmt(c1.x)},${fmt(c1.y)} ${fmt(c2.x)},${fmt(c2.y)} ${fmt(p2.x)},${fmt(p2.y)}`;
  }
  return d;
}

type RouteTrailMapProps = {
  stops: SavedRouteStop[];
  /** Small place caption in the corner (e.g. the first stop's neighborhood). */
  caption?: string | null;
};

// A hand-drawn-feeling preview of a saved route: no map tiles (and no Mapbox
// request per card), just the stops' real relative positions on a faint
// contour-and-grid ground, joined by a dashed trail in the site's
// trail-gradient colors with numbered stop markers.
export function RouteTrailMap({ stops, caption }: RouteTrailMapProps) {
  const gradientId = `trail-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const points = stops.length > 0 ? project(stops) : [];
  const path = trailPath(points);

  return (
    <div className={styles.ground}>
      <span className={styles.contours} aria-hidden />
      <svg className={styles.svg} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" aria-hidden>
        <defs>
          {/* userSpaceOnUse: a perfectly straight vertical trail has a
              zero-width bounding box, which would blank a bbox gradient. */}
          <linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2={W} y2="0">
            <stop offset="0%" style={{ stopColor: 'var(--color-trail-1)' }} />
            <stop offset="55%" style={{ stopColor: 'var(--color-trail-2)' }} />
            <stop offset="100%" style={{ stopColor: 'var(--color-trail-3)' }} />
          </linearGradient>
        </defs>
        {path ? (
          <>
            <path d={path} className={styles.trailGlow} stroke={`url(#${gradientId})`} />
            <path d={path} className={styles.trail} stroke={`url(#${gradientId})`} />
          </>
        ) : null}
        {points.map((p, i) => {
          const end = i === 0 || i === points.length - 1;
          return (
            <g key={stops[i].key} transform={`translate(${fmt(p.x)},${fmt(p.y)})`}>
              <circle r={end ? 9 : 8} className={end ? styles.stopEnd : styles.stop} />
              <text className={end ? styles.stopNumEnd : styles.stopNum} textAnchor="middle" dy="0.35em">
                {i + 1}
              </text>
            </g>
          );
        })}
      </svg>
      {caption ? <span className={styles.caption}>{caption}</span> : null}
      <span className={styles.compass} aria-hidden>
        N
      </span>
    </div>
  );
}
