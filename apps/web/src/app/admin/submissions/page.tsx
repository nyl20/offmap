import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getSubmissionsForReview, isCurrentUserAdmin, type CommunitySubmissionStatus } from '@offmap/db';

import { SubmissionReviewCard } from '@/components/admin/submission-review-card';
import { getServerSupabase } from '@/lib/supabase/server';

import styles from '../organizers/page.module.css';

export const metadata: Metadata = { title: 'Submission review — OFFMAP', robots: { index: false } };

const TABS: { key: CommunitySubmissionStatus; label: string }[] = [
  { key: 'pending', label: 'Pending' },
  { key: 'promoted', label: 'Approved' },
  { key: 'duplicate', label: 'Already on map' },
  { key: 'discarded', label: 'Rejected' },
];

type PageProps = { searchParams: Promise<{ status?: string }> };

// Community submissions from /suggest. Checks + the drafted listing come from
// data/ingestion/db/submission-checks.js (runner stage or
// `npm run check-submissions`); approving writes the listing through
// /api/admin/submissions/[id]. Admins only, like /admin/organizers.
export default async function AdminSubmissionsPage({ searchParams }: PageProps) {
  const supabase = await getServerSupabase();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect('/sign-in?next=/admin/submissions');
  if (!(await isCurrentUserAdmin(supabase))) notFound();

  const { status } = await searchParams;
  const active = TABS.find((t) => t.key === status)?.key ?? 'pending';
  const submissions = await getSubmissionsForReview(supabase, [active]);

  return (
    <main className={`container ${styles.page}`}>
      <h1 className={styles.title}>Community submissions</h1>
      <nav className={styles.tabs} aria-label="Status">
        {TABS.map((t) => (
          <Link key={t.key} href={`/admin/submissions?status=${t.key}`} className={t.key === active ? styles.tabActive : styles.tab}>
            {t.label}
          </Link>
        ))}
        <Link href="/admin/organizers" className={styles.tab}>
          Organizers →
        </Link>
      </nav>
      {submissions.length === 0 ? (
        <p className={styles.empty}>Nothing here.</p>
      ) : (
        <div className={styles.list}>
          {submissions.map((s) => (
            <SubmissionReviewCard key={s.id} submission={s} />
          ))}
        </div>
      )}
    </main>
  );
}
