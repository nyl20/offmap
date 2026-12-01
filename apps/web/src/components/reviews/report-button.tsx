'use client';

import { useState } from 'react';
import { FlagIcon } from '@phosphor-icons/react/ssr';

import { reportContent } from '@offmap/db';

import { useAuth } from '@/lib/auth-context';
import { getBrowserSupabase } from '@/lib/supabase/client';
import styles from './report-button.module.css';

const REASONS: { value: 'spam' | 'offensive' | 'not_relevant' | 'other'; label: string }[] = [
  { value: 'spam', label: 'Spam' },
  { value: 'offensive', label: 'Offensive' },
  { value: 'not_relevant', label: "Doesn't belong here" },
  { value: 'other', label: 'Other' },
];

type ReportButtonProps = { reviewId?: number; photoId?: number; photoCommentId?: number };

// Three reports on the same target auto-hides it (apply_report_threshold()
// in supabase/migrations_archive/20261201000000_add_reviews_and_photos.sql and
// 20261202000000_add_photo_social_and_been_there.sql) — this button doesn't
// know or show that count, it just records the user's report.
export function ReportButton({ reviewId, photoId, photoCommentId }: ReportButtonProps) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);

  if (!user) return null;
  if (done) return <span className={styles.done}>Reported</span>;

  async function handleReport(reason: (typeof REASONS)[number]['value']) {
    setOpen(false);
    try {
      const supabase = getBrowserSupabase();
      await reportContent(supabase, { reporterId: user!.id, reviewId, photoId, photoCommentId, reason });
      setDone(true);
    } catch (err) {
      console.error('failed to report content', err);
    }
  }

  return (
    <span className={styles.wrap}>
      <button type="button" className={styles.trigger} onClick={() => setOpen((v) => !v)}>
        <FlagIcon size={12} />
        Report
      </button>
      {open ? (
        <span className={styles.menu} role="menu">
          {REASONS.map((reason) => (
            <button key={reason.value} type="button" className={styles.reason} onClick={() => handleReport(reason.value)}>
              {reason.label}
            </button>
          ))}
        </span>
      ) : null}
    </span>
  );
}
