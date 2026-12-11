'use client';

import { useEffect, useRef, useState } from 'react';
import { CaretDownIcon } from '@phosphor-icons/react/ssr';

import { MARKET_SLUGS, MARKETS } from '@offmap/shared';

import { useMarket } from '@/lib/market-context';
import styles from './market-switcher.module.css';

// The header's "in {market}" label, made clickable — the way a user
// switches markets in the moment (localStorage-persisted; no geolocation).
// A signed-in user's default city (account settings) wins on the next load. Lives
// next to the OFFMAP logo, not inside its <Link>, so this button and the
// logo's navigation don't nest (a <button> inside an <a> is invalid HTML
// and would fire both on click).
export function MarketSwitcher() {
  const { market, setMarket } = useMarket();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(e: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div className={styles.root} ref={rootRef}>
      <button
        type="button"
        className={styles.trigger}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        in <span className={styles.fullName}>{MARKETS[market].displayName}</span>
        <span className={styles.shortName}>{MARKETS[market].shortName}</span>
        <CaretDownIcon weight="bold" size={10} className={styles.caret} />
      </button>
      {open && (
        <ul className={styles.menu} role="menu">
          {MARKET_SLUGS.map((slug) => (
            <li key={slug} role="none">
              <button
                type="button"
                role="menuitem"
                className={styles.menuItem}
                aria-current={slug === market}
                onClick={() => {
                  setMarket(slug);
                  setOpen(false);
                }}
              >
                {MARKETS[slug].displayName}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
