'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { XIcon } from '@phosphor-icons/react/ssr';

import { TOUR_START_EVENT } from '@/components/tour/tour-provider';
import { AccountExperience } from './account-experience';
import styles from './account-settings-drawer.module.css';

function noopSubscribe() {
  return () => {};
}

type AccountSettingsDrawerProps = {
  open: boolean;
  onClose: () => void;
  email: string | null;
  phone: string | null;
};

// Slide-over holding the sign-in / linked-accounts / delete-account controls
// that used to be the whole /account page. Portaled to <body> for the same
// reason as ImageLightbox (no ancestor transform can hijack position: fixed).
// Kept mounted while closed so the slide-out transition can play.
export function AccountSettingsDrawer({ open, onClose, email, phone }: AccountSettingsDrawerProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  // false during SSR + hydration, true after — so the portal never renders
  // server-side (no document) or mismatches the hydrated markup.
  const mounted = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false
  );

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const previouslyFocused = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
      previouslyFocused?.focus?.();
    };
  }, [open, onClose]);

  // Replaying a tour from Settings: get out of the way of the spotlight.
  useEffect(() => {
    if (!open) return;
    window.addEventListener(TOUR_START_EVENT, onClose);
    return () => window.removeEventListener(TOUR_START_EVENT, onClose);
  }, [open, onClose]);

  if (!mounted) return null;

  return createPortal(
    <div className={`${styles.root} ${open ? styles.open : ''}`} aria-hidden={!open}>
      <div className={styles.backdrop} onClick={onClose} />
      <div
        ref={panelRef}
        className={styles.panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-settings-title"
        tabIndex={-1}
        inert={!open}
      >
        <header className={styles.head}>
          <div>
            <span className={styles.eyebrow}>Your account</span>
            <h2 className={styles.title} id="account-settings-title">
              Account settings
            </h2>
          </div>
          <button type="button" className={styles.close} onClick={onClose} aria-label="Close settings">
            <XIcon size={16} weight="bold" />
          </button>
        </header>
        <AccountExperience email={email} phone={phone} variant="drawer" />
      </div>
    </div>,
    document.body
  );
}
