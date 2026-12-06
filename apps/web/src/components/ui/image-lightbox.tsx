'use client';

import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { ArrowRightIcon, XIcon } from '@phosphor-icons/react/ssr';

import styles from './image-lightbox.module.css';

type ImageLightboxProps = {
  imageUrl: string;
  onClose: () => void;
  /** Optional pill pinned to the top of the overlay, e.g. "View venue" → its detail page. */
  action?: { label: string; href: string };
  /** Optional caption under the action pill (e.g. the place's name). */
  caption?: string;
};

// Portaled to <body> rather than rendered in place — callers typically sit
// inside a `position: relative; overflow: hidden` crop container (e.g. the
// detail-hero image), and a plain fixed-position child would depend on no
// ancestor ever introducing a transform/filter (which would otherwise
// quietly turn it into that ancestor's containing block instead of the
// viewport's).
export function ImageLightbox({ imageUrl, onClose, action, caption }: ImageLightboxProps) {
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  return createPortal(
    <div className={styles.backdrop} onClick={onClose}>
      <button type="button" className={styles.close} aria-label="Close" onClick={onClose}>
        <XIcon weight="bold" size={18} />
      </button>
      {action ? (
        <div className={styles.topBar} onClick={(event) => event.stopPropagation()}>
          <Link href={action.href} className={styles.action}>
            {action.label}
            <ArrowRightIcon weight="bold" size={14} />
          </Link>
          {caption ? <span className={styles.caption}>{caption}</span> : null}
        </div>
      ) : null}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={imageUrl} alt="" className={styles.image} onClick={(event) => event.stopPropagation()} />
    </div>,
    document.body
  );
}
