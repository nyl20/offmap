import type { ReactNode } from 'react';

import styles from './auth-shell.module.css';

/**
 * Full-height backdrop for the auth pages (sign-in / sign-up, reset
 * password): topo-map contour rings radiating out from behind a centered
 * frosted card, over one soft brand glow for the glass to pick up.
 * Purely decorative — aria-hidden, and the theme swap happens in CSS.
 */
export function AuthStage({ children }: { children: ReactNode }) {
  return (
    <main className={styles.stage}>
      <div className={styles.ambient} aria-hidden="true">
        <span className={styles.glow} />
        <span className={styles.contours} />
      </div>
      <div className={styles.content}>{children}</div>
    </main>
  );
}

/** The site mark — same dot-in-a-rounded-square as the browser tab icon (app/icon.svg). */
export function OffmapMark() {
  return (
    <span className={styles.mark} aria-hidden="true">
      <span className={styles.markDot} />
    </span>
  );
}

type AuthCardHeadProps = {
  /** Small step counter above the title, e.g. "Step 2 of 2". */
  step?: string;
  title: string;
  subtitle?: ReactNode;
};

/** Mark + title block at the top of an auth card. */
export function AuthCardHead({ step, title, subtitle }: AuthCardHeadProps) {
  return (
    <div className={styles.head}>
      <OffmapMark />
      {step ? <span className={styles.step}>{step}</span> : null}
      <h1 className={styles.title}>{title}</h1>
      {subtitle ? <p className={styles.subtitle}>{subtitle}</p> : null}
    </div>
  );
}
