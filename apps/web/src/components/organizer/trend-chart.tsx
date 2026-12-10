'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

import { getPageZoom } from '@/lib/page-zoom';

import styles from './trend-chart.module.css';

export type TrendPoint = { day: string; value: number };

type TrendChartProps = {
  /** Series name, e.g. "Views" — named in the title, so no legend box (single series). */
  label: string;
  points: TrendPoint[];
  /** Hold the previous render dimmed while the parent refetches. */
  stale?: boolean;
};

const PLOT_HEIGHT = 180;
const AXIS_BAND = 26;
const LEFT = 36;
const RIGHT = 12;
const TOP = 10;

const DAY_LABEL = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const DAY_LONG = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

function niceMax(v: number): number {
  if (v <= 4) return 4;
  const mag = 10 ** Math.floor(Math.log10(v));
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (step * mag >= v) return step * mag;
  }
  return 10 * mag;
}

function parseDay(day: string) {
  return new Date(`${day}T00:00:00Z`);
}

// Single-series area chart: 2px line, ~10% area wash, hairline solid grid,
// crosshair that snaps to the nearest day (pointer + arrow keys), tooltip
// with the value leading, and a table-view twin so no value is hover-only.
export function TrendChart({ label, points, stale = false }: TrendChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [active, setActive] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(280, Math.round(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [showTable]);

  const geo = useMemo(() => {
    const max = niceMax(Math.max(0, ...points.map((p) => p.value)));
    const innerW = width - LEFT - RIGHT;
    const n = Math.max(points.length - 1, 1);
    const x = (i: number) => LEFT + (innerW * i) / n;
    const y = (v: number) => TOP + PLOT_HEIGHT - (PLOT_HEIGHT * v) / max;
    const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
    const area = points.length
      ? `${line} L${x(points.length - 1).toFixed(1)},${y(0)} L${x(0).toFixed(1)},${y(0)} Z`
      : '';
    const ticks = [0, max / 2, max];
    // ~6 x labels max, always including the last day.
    const every = Math.max(1, Math.ceil(points.length / 6));
    const xLabels = points
      .map((p, i) => ({ i, p }))
      .filter(({ i }) => i % every === 0 || i === points.length - 1)
      .filter(({ i }, k, arr) => !(k === arr.length - 2 && points.length - 1 - i < every / 2));
    return { max, x, y, line, area, ticks, xLabels, innerW };
  }, [points, width]);

  const total = points.reduce((s, p) => s + p.value, 0);
  const activePoint = active != null ? points[active] : null;

  function indexFromClientX(clientX: number) {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect || points.length === 0) return null;
    // clientX/rect are on-screen px; LEFT and geo come from CSS px (ResizeObserver).
    const rel = ((clientX - rect.left) / getPageZoom() - LEFT) / geo.innerW;
    return Math.min(points.length - 1, Math.max(0, Math.round(rel * (points.length - 1))));
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (points.length === 0) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const delta = e.key === 'ArrowRight' ? 1 : -1;
      setActive((cur) => Math.min(points.length - 1, Math.max(0, (cur ?? points.length - 1) + (cur == null ? 0 : delta))));
    } else if (e.key === 'Escape') {
      setActive(null);
    }
  }

  return (
    <div className={`${styles.chart} ${stale ? styles.stale : ''}`}>
      <div className={styles.head}>
        <p className={styles.summary}>
          <strong>{total.toLocaleString()}</strong> {label.toLowerCase()} in this range
        </p>
        <button type="button" className={styles.tableToggle} onClick={() => setShowTable((v) => !v)} aria-pressed={showTable}>
          {showTable ? 'Show chart' : 'Show table'}
        </button>
      </div>

      {showTable ? (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <caption className={styles.srOnly}>{label} per day</caption>
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col">{label}</th>
              </tr>
            </thead>
            <tbody>
              {[...points].reverse().map((p) => (
                <tr key={p.day}>
                  <td>{DAY_LONG.format(parseDay(p.day))}</td>
                  <td>{p.value.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          ref={wrapRef}
          className={styles.plot}
          style={{ height: PLOT_HEIGHT + TOP + AXIS_BAND }}
          onPointerMove={(e) => setActive(indexFromClientX(e.clientX))}
          onPointerLeave={() => setActive(null)}
        >
          <svg
            width={width}
            height={PLOT_HEIGHT + TOP + AXIS_BAND}
            role="img"
            aria-label={`${label} per day, ${points.length} days, ${total} total. Use arrow keys to read each day.`}
            tabIndex={0}
            onKeyDown={onKeyDown}
            onFocus={() => setActive((cur) => cur ?? (points.length ? points.length - 1 : null))}
            onBlur={() => setActive(null)}
            className={styles.svg}
          >
            {geo.ticks.map((t) => (
              <g key={t}>
                <line x1={LEFT} x2={width - RIGHT} y1={geo.y(t)} y2={geo.y(t)} className={styles.grid} />
                <text x={LEFT - 8} y={geo.y(t)} className={styles.yTick} textAnchor="end" dominantBaseline="middle">
                  {Number.isInteger(t) ? t.toLocaleString() : t.toFixed(1)}
                </text>
              </g>
            ))}
            {geo.xLabels.map(({ i, p }) => (
              <text
                key={p.day}
                x={geo.x(i)}
                y={TOP + PLOT_HEIGHT + 18}
                className={styles.xTick}
                textAnchor={i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}
              >
                {DAY_LABEL.format(parseDay(p.day))}
              </text>
            ))}
            <path d={geo.area} className={styles.area} />
            <path d={geo.line} className={styles.line} />
            {activePoint && active != null ? (
              <>
                <line x1={geo.x(active)} x2={geo.x(active)} y1={TOP} y2={TOP + PLOT_HEIGHT} className={styles.crosshair} />
                <circle cx={geo.x(active)} cy={geo.y(activePoint.value)} r={5} className={styles.dot} />
              </>
            ) : null}
          </svg>
          {activePoint && active != null ? (
            <div
              className={styles.tooltip}
              style={{
                left: Math.min(Math.max(geo.x(active), 70), width - 70),
                top: Math.max(geo.y(activePoint.value) - 12, 0),
              }}
              role="status"
            >
              <span className={styles.tooltipValue}>
                <span className={styles.key} aria-hidden="true" />
                {activePoint.value.toLocaleString()}
              </span>
              <span className={styles.tooltipLabel}>
                {label} · {DAY_LONG.format(parseDay(activePoint.day))}
              </span>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
