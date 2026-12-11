import type { CSSProperties } from 'react';
import { MapPinPlusIcon, XIcon } from '@phosphor-icons/react/ssr';

import styles from './saved-hero.module.css';

type LedgerItem = { value: number; label: string; tone: string; href?: string };

type SavedHeroProps = {
  saved: number;
  neighborhoods: number;
  routes: number;
  flags: number;
  picking: boolean;
  onPlot: () => void;
};

function plural(n: number, one: string, many: string) {
  return n === 1 ? one : many;
}

export function SavedHero({ saved, neighborhoods, routes, flags, picking, onPlot }: SavedHeroProps) {
  // Tones match the profile's stat tiles (Saved coral, Been purple) plus the
  // trail colors, so the same numbers look the same across the site.
  const ledger: LedgerItem[] = [
    { value: saved, label: plural(saved, 'thing kept', 'things kept'), tone: '#ef8a73' },
    { value: neighborhoods, label: plural(neighborhoods, 'neighborhood', 'neighborhoods'), tone: 'var(--color-trail-1)' },
    { value: routes, label: plural(routes, 'route', 'routes'), tone: 'var(--color-trail-2)' },
    { value: flags, label: plural(flags, 'flag planted', 'flags planted'), tone: '#b48ad6', href: flags > 0 ? '#saved-flags' : undefined },
  ];

  return (
    <section className={styles.hero}>
      <span className={styles.contours} aria-hidden />
      <div className={styles.copy}>
        <h1 className={styles.title}>Saved</h1>
        <p className={styles.subtitle}>Your corner of the city — the shows, spots and walks you&apos;re keeping for later.</p>
        <ul className={styles.ledger} aria-label="Your saves at a glance">
          {ledger.map((item) => (
            <li key={item.label} style={{ '--tone': item.tone } as CSSProperties}>
              {item.href ? (
                <a href={item.href} className={styles.ledgerLink}>
                  <span className={styles.value}>{item.value}</span> {item.label}
                </a>
              ) : (
                <>
                  <span className={styles.value}>{item.value}</span> {item.label}
                </>
              )}
            </li>
          ))}
        </ul>
      </div>
      <button type="button" className={`${styles.plot} ${picking ? styles.plotActive : ''}`} onClick={onPlot}>
        {picking ? <XIcon weight="bold" size={16} /> : <MapPinPlusIcon weight="bold" size={18} />}
        {picking ? 'Stop picking' : 'Plot a route'}
      </button>
    </section>
  );
}
