import { ArrowRightIcon } from '@phosphor-icons/react/ssr';

import styles from './section-head.module.css';

type SectionHeadProps = {
  title: string;
  count?: number;
  subtitle?: string;
  /** e.g. "See all" — switches the page's kind tab. */
  action?: { label: string; onClick: () => void };
  id?: string;
};

// Section title + a dashed trail-colored rule (the same dashes as a route's
// trail) + count. The rule is the page's recurring "this is a map" thread.
export function SectionHead({ title, count, subtitle, action, id }: SectionHeadProps) {
  return (
    <header className={styles.wrap}>
      <div className={styles.row}>
        <h2 className={styles.title} id={id}>
          {title}
        </h2>
        {count != null ? <span className={styles.count}>{count}</span> : null}
        <span className={styles.rule} aria-hidden />
        {action ? (
          <button type="button" className={styles.action} onClick={action.onClick}>
            {action.label} <ArrowRightIcon weight="bold" size={12} />
          </button>
        ) : null}
      </div>
      {subtitle ? <p className={styles.subtitle}>{subtitle}</p> : null}
    </header>
  );
}
