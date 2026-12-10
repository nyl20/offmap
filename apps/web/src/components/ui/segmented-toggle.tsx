'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';

import { getPageZoom } from '@/lib/page-zoom';

import styles from './segmented-toggle.module.css';

export type SegmentedToggleItem = {
  key: string;
  label: string;
  /** Present -> renders as a real navigation link. Absent -> client-side onChange. */
  href?: string;
  /** Present -> renders this icon in place of the text label (label becomes the accessible name only). */
  icon?: React.ReactNode;
  /** Guided-tour anchor (see components/tour/tours.ts). */
  tourId?: string;
};

type SegmentedToggleProps = {
  items: SegmentedToggleItem[];
  activeKey: string;
  onChange?: (key: string) => void;
  size?: 'sm' | 'md';
  /** Extra class on the track (e.g. a translucent skin on glass surfaces). */
  className?: string;
  'aria-label'?: string;
};

export function SegmentedToggle({ items, activeKey, onChange, size = 'md', className: trackClassName, ...rest }: SegmentedToggleProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Map<string, HTMLElement>>(new Map());
  const [indicator, setIndicator] = useState<{ left: number; width: number } | null>(null);

  useLayoutEffect(() => {
    function measure() {
      const track = trackRef.current;
      const el = itemRefs.current.get(activeKey);
      if (!track || !el) {
        setIndicator(null);
        return;
      }
      // A track can be made horizontally scrollable from outside (the site
      // header does on narrow phones) — keep the active item in view.
      if (track.scrollWidth > track.clientWidth) {
        const start = el.offsetLeft;
        const end = start + el.offsetWidth;
        if (start < track.scrollLeft) track.scrollLeft = start - 4;
        else if (end > track.scrollLeft + track.clientWidth) track.scrollLeft = end - track.clientWidth + 4;
      }
      const trackRect = track.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      // Rects are on-screen px; the indicator's style is in CSS px. The
      // indicator lives inside the (possibly scrolled) track, so add the
      // track's scroll offset back.
      const zoom = getPageZoom();
      setIndicator({ left: (elRect.left - trackRect.left) / zoom + track.scrollLeft, width: elRect.width / zoom });
    }
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [activeKey, items]);

  return (
    <div className={`${styles.track} ${styles[size]}${trackClassName ? ` ${trackClassName}` : ''}`} ref={trackRef} role="tablist" aria-label={rest['aria-label']}>
      {indicator ? (
        <div className={styles.indicator} style={{ transform: `translateX(${indicator.left}px)`, width: indicator.width }} />
      ) : null}
      {items.map((item) => {
        const isActive = item.key === activeKey;
        const className = `${styles.item} ${item.icon ? styles.itemIcon : ''} ${isActive ? styles.itemActive : ''}`;
        const content = item.icon ? (
          <>
            {item.icon}
            <span className={styles.srOnly}>{item.label}</span>
          </>
        ) : (
          item.label
        );
        const setRef = (el: HTMLElement | null) => {
          if (el) itemRefs.current.set(item.key, el);
        };

        if (item.href) {
          return (
            <Link
              key={item.key}
              href={item.href}
              ref={setRef}
              className={className}
              role="tab"
              aria-selected={isActive}
              aria-label={item.icon ? item.label : undefined}
              title={item.icon ? item.label : undefined}
              data-tour={item.tourId}
            >
              {content}
            </Link>
          );
        }
        return (
          <button
            key={item.key}
            type="button"
            ref={setRef}
            className={className}
            role="tab"
            aria-selected={isActive}
            aria-label={item.icon ? item.label : undefined}
            title={item.icon ? item.label : undefined}
            data-tour={item.tourId}
            onClick={() => onChange?.(item.key)}
          >
            {content}
          </button>
        );
      })}
    </div>
  );
}
