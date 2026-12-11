'use client';

import type { AnchorHTMLAttributes, MouseEvent } from 'react';

// A link that opens an outside site in a new tab, and still works when the
// browser won't open one.
//
// Many phone apps show web pages in their own built-in browser (links opened
// from Instagram, Gmail, Messages previews and the like). Those often drop
// target="_blank" taps without doing anything: the page stays put, and only
// long-press → Open works. So on touch devices this opens the tab itself,
// and if the browser refuses (window.open returns null), it opens the site
// in the current tab instead. Desktop keeps the plain native link.
export function ExternalLink({ onClick, rel, ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  function handleClick(e: MouseEvent<HTMLAnchorElement>) {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (window.matchMedia('(hover: hover)').matches) return;
    const href = e.currentTarget.href;
    if (!href) return;
    e.preventDefault();
    // Not passing 'noopener' here: with it, window.open always returns null,
    // which would hide whether the tab opened. The opener is cut right after.
    const opened = window.open(href, '_blank');
    if (opened) {
      try {
        opened.opener = null;
      } catch {
        // Cross-origin access can throw on some browsers; nothing to undo.
      }
      return;
    }
    window.location.assign(href);
  }

  return <a target="_blank" rel={rel ?? 'noopener noreferrer'} {...props} onClick={handleClick} />;
}
