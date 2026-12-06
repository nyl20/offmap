import Link from 'next/link';
import { HourglassIcon, MegaphoneIcon, WarningCircleIcon } from '@phosphor-icons/react/ssr';
import type { OrganizerRow } from '@offmap/db';

import styles from './organizer-status-card.module.css';

type OrganizerStatusCardProps = {
  organizer: OrganizerRow | null;
  /** Chose "Post events" at sign-up but never submitted the application. */
  wantsOrganizer: boolean;
  reviewNote: string | null;
};

// Shown above the regular profile for anyone whose organizer account isn't
// (yet) approved. Approved organizers get the dashboard instead.
export function OrganizerStatusCard({ organizer, wantsOrganizer, reviewNote }: OrganizerStatusCardProps) {
  if (!organizer) {
    if (!wantsOrganizer) return null;
    return (
      <div className={styles.card}>
        <MegaphoneIcon size={22} weight="duotone" className={styles.icon} />
        <div className={styles.body}>
          <p className={styles.title}>Finish your organizer application</p>
          <p className={styles.text}>A few quick questions and you’re in the review queue.</p>
        </div>
        <Link href="/organizer/apply" className={styles.button}>
          Continue
        </Link>
      </div>
    );
  }

  if (organizer.status === 'pending') {
    return (
      <div className={styles.card}>
        <HourglassIcon size={22} weight="duotone" className={styles.icon} />
        <div className={styles.body}>
          <p className={styles.title}>Your organizer application is in review</p>
          <p className={styles.text}>
            We usually review within two days and may DM you on Instagram or email you to confirm. Your dashboard appears
            here once you’re approved.
          </p>
        </div>
        <Link href="/organizer/apply" className={styles.secondary}>
          Edit answers
        </Link>
      </div>
    );
  }

  if (organizer.status === 'rejected') {
    return (
      <div className={`${styles.card} ${styles.warn}`}>
        <WarningCircleIcon size={22} weight="duotone" className={styles.icon} />
        <div className={styles.body}>
          <p className={styles.title}>Your organizer application wasn’t approved</p>
          <p className={styles.text}>{reviewNote ?? 'You can update your answers and resubmit.'}</p>
        </div>
        <Link href="/organizer/apply" className={styles.button}>
          Edit & resubmit
        </Link>
      </div>
    );
  }

  if (organizer.status === 'suspended') {
    return (
      <div className={`${styles.card} ${styles.warn}`}>
        <WarningCircleIcon size={22} weight="duotone" className={styles.icon} />
        <div className={styles.body}>
          <p className={styles.title}>Your organizer account is suspended</p>
          <p className={styles.text}>
            Your events are hidden from the map. {reviewNote ?? ''} Reach out through the feedback board if you think
            this is a mistake.
          </p>
        </div>
      </div>
    );
  }

  return null;
}
