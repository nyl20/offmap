// globals.css scales the whole page with `zoom` on <html> on wide screens
// (--page-zoom). Under CSS zoom, getBoundingClientRect(), pointer clientX/Y,
// window.innerWidth/innerHeight and <html>.clientWidth/Height report
// on-screen pixels, while inline styles (left, top, width, transforms) are
// in the page's own CSS pixels, which zoom then scales again. Divide
// measured values by this before writing them back into styles.
//
// Measured from <body> rather than read from the CSS variable, so it reflects
// whatever the browser actually does with `zoom` (1 when nothing is zoomed,
// or when a browser reports rects unzoomed).
export function getPageZoom(): number {
  if (typeof document === 'undefined' || !document.body) return 1;
  const cssWidth = document.body.offsetWidth;
  if (!cssWidth) return 1;
  const zoom = document.body.getBoundingClientRect().width / cssWidth;
  return Math.abs(zoom - 1) < 0.01 ? 1 : zoom;
}
