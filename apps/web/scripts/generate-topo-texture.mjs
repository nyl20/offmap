// Generates public/textures/topo.svg — the faint topographic contour lines
// behind every page (globals.css, body::after mask). Seamlessly tiling:
// the terrain is periodic Perlin fBm with domain warping, traced into
// contours with marching squares, smoothed and simplified. Re-run to change
// the terrain (seed) or density (LEVELS / octaves):
//
//   node scripts/generate-topo-texture.mjs public/textures/topo.svg 11
//
import fs from 'node:fs';
const [,, outPath, seedArg] = process.argv;
const W = 1200;            // tile size (px)
const N = 240;             // grid cells per side (5px step)
const LEVELS = 24;         // contour count across the value range
const INDEX_EVERY = 5;     // every 5th line is an "index contour"

function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const rnd = mulberry32(Number(seedArg ?? 11));
const lerp = (a, b, t) => a + (b - a) * t;
const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
function perlin(period) {
  const grads = Array.from({ length: period * period }, () => { const a = rnd() * Math.PI * 2; return [Math.cos(a), Math.sin(a)]; });
  const g = (ix, iy) => grads[(((iy % period) + period) % period) * period + (((ix % period) + period) % period)];
  return (u, v) => {
    const x = u * period, y = v * period;
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const d = (ix, iy, dx, dy) => { const q = g(ix, iy); return q[0] * dx + q[1] * dy; };
    const a = fade(fx), b = fade(fy);
    return lerp(lerp(d(x0, y0, fx, fy), d(x0 + 1, y0, fx - 1, fy), a), lerp(d(x0, y0 + 1, fx, fy - 1), d(x0 + 1, y0 + 1, fx - 1, fy - 1), a), b);
  };
}
const octaves = [[perlin(3), 1], [perlin(6), 0.5], [perlin(12), 0.22], [perlin(24), 0.08]];
const warpU = perlin(2), warpV = perlin(2);
const field = (u, v) => {
  const wu = u + 0.09 * warpU(u, v), wv = v + 0.09 * warpV(u, v);
  let s = 0; for (const [n, amp] of octaves) s += n(wu, wv) * amp; return s;
};

// Sample (periodic: index N === index 0).
const F = [];
for (let j = 0; j <= N; j++) { F.push([]); for (let i = 0; i <= N; i++) F[j].push(field((i % N) / N, (j % N) / N)); }
let min = Infinity, max = -Infinity;
for (const row of F) for (const x of row) { if (x < min) min = x; if (x > max) max = x; }
const step = W / N;

// Marching squares → segments keyed by edge ids, then traced into polylines.
const paths = [];
for (let L = 1; L < LEVELS; L++) {
  const lv = lerp(min, max, L / LEVELS);
  const pts = new Map();     // edgeId -> [x,y]
  const adj = new Map();     // edgeId -> [edgeId,...]
  const pt = (id, x, y) => { if (!pts.has(id)) pts.set(id, [x, y]); };
  const link = (a, b) => { (adj.get(a) ?? adj.set(a, []).get(a)).push(b); (adj.get(b) ?? adj.set(b, []).get(b)).push(a); };
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const a = F[j][i], b = F[j][i + 1], c = F[j + 1][i + 1], d = F[j + 1][i];
    const code = (a > lv ? 8 : 0) | (b > lv ? 4 : 0) | (c > lv ? 2 : 0) | (d > lv ? 1 : 0);
    if (code === 0 || code === 15) continue;
    const top = `h${i},${j}`, bottom = `h${i},${j + 1}`, left = `v${i},${j}`, right = `v${i + 1},${j}`;
    const x = i * step, y = j * step;
    const t = (p, q) => (lv - p) / (q - p);
    pt(top, x + t(a, b) * step, y); pt(bottom, x + t(d, c) * step, y + step);
    pt(left, x, y + t(a, d) * step); pt(right, x + step, y + t(b, c) * step);
    const center = (a + b + c + d) / 4 > lv;
    const S = {
      1: [[left, bottom]], 2: [[bottom, right]], 3: [[left, right]], 4: [[top, right]],
      5: center ? [[left, top], [bottom, right]] : [[left, bottom], [top, right]],
      6: [[top, bottom]], 7: [[left, top]], 8: [[left, top]], 9: [[top, bottom]],
      10: center ? [[top, right], [left, bottom]] : [[left, top], [bottom, right]],
      11: [[top, right]], 12: [[left, right]], 13: [[bottom, right]], 14: [[left, bottom]],
    }[code];
    for (const [p, q] of S) link(p, q);
  }
  const seen = new Set();
  const key = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const trace = (start) => {
    const line = [start]; let prev = null, cur = start;
    for (;;) {
      const next = (adj.get(cur) ?? []).find((n) => n !== prev && !seen.has(key(cur, n)));
      if (!next) break;
      seen.add(key(cur, next)); line.push(next); prev = cur; cur = next;
      if (next === start) break;
    }
    return line;
  };
  // Open lines first (start at degree-1 ends), then closed loops.
  for (const [id, ns] of adj) if (ns.length === 1 && !seen.has(key(id, ns[0]))) paths.push({ L, pts: trace(id).map((e) => pts.get(e)) });
  for (const [id, ns] of adj) for (const n of ns) if (!seen.has(key(id, n))) paths.push({ L, pts: trace(id).map((e) => pts.get(e)) });
}

// Chaikin smoothing (keeps open ends) + Ramer–Douglas–Peucker simplify.
const closed = (p) => p.length > 2 && p[0][0] === p.at(-1)[0] && p[0][1] === p.at(-1)[1];
function chaikin(p) {
  const isClosed = closed(p); const out = isClosed ? [] : [p[0]];
  for (let k = 0; k < p.length - 1; k++) { const [x0, y0] = p[k], [x1, y1] = p[k + 1]; out.push([0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1], [0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1]); }
  if (isClosed) out.push(out[0]); else out.push(p.at(-1));
  return out;
}
function rdp(p, eps) {
  if (p.length < 3) return p;
  const [x0, y0] = p[0], [x1, y1] = p.at(-1); const dx = x1 - x0, dy = y1 - y0; const len = Math.hypot(dx, dy) || 1;
  let idx = 0, dmax = 0;
  for (let k = 1; k < p.length - 1; k++) { const d = Math.abs(dy * p[k][0] - dx * p[k][1] + x1 * y0 - y1 * x0) / len; if (d > dmax) { dmax = d; idx = k; } }
  if (dmax <= eps) return [p[0], p.at(-1)];
  return [...rdp(p.slice(0, idx + 1), eps).slice(0, -1), ...rdp(p.slice(idx), eps)];
}
const fmt = (n) => (Math.round(n * 10) / 10).toString();
const toD = (p) => 'M' + p.map(([x, y]) => `${fmt(x)} ${fmt(y)}`).join('L');
let minor = '', index = '';
let count = 0;
for (const { L, pts } of paths) {
  if (pts.length < 2) continue;
  const p = rdp(chaikin(chaikin(pts)), 0.35);
  const d = toD(p); count += p.length;
  if (L % INDEX_EVERY === 0) index += d; else minor += d;
}
// The tile is drawn with 8 neighbours via <use> so strokes crossing an
// edge continue seamlessly into the next tile.
const uses = [];
for (const dy of [-W, 0, W]) for (const dx of [-W, 0, W]) uses.push(`<use href="#t" x="${dx}" y="${dy}"/>`);
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${W}" viewBox="0 0 ${W} ${W}"><defs><g id="t" fill="none" stroke="#000" stroke-linejoin="round" stroke-linecap="round"><path stroke-opacity=".55" stroke-width="1" d="${minor}"/><path stroke-width="1.6" d="${index}"/></g></defs>${uses.join('')}</svg>`;
fs.writeFileSync(outPath, svg);
console.log(`wrote ${outPath}: ${(svg.length / 1024).toFixed(1)} KB, ${paths.length} lines, ${count} points`);
