import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getOrganizersForReview, isCurrentUserAdmin, type OrganizerStatus } from '@offmap/db';

import { AdminOrganizerCard } from '@/components/organizer/admin-organizer-card';
import { getServerSupabase } from '@/lib/supabase/server';

import styles from './page.module.css';

export const metadata: Metadata = { title: 'Organizer review — OFFMAP', robots: { index: false } };

const TABS: { key: OrganizerStatus; label: string }[] = [
  { key: 'pending', label: 'Pending' },
  { key: 'approved', label: 'Approved' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'suspended', label: 'Suspended' },
];

type PageProps = { searchParams: Promise<{ status?: string }> };

// Admins are rows in public.admins (added by hand in SQL). Everyone else
// gets a 404 — the RPCs and RLS enforce the same thing server-side anyway.
export default async function AdminOrganizersPage({ searchParams }: PageProps) {
  const supabase = await getServerSupabase();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect('/sign-in?next=/admin/organizers');
  if (!(await isCurrentUserAdmin(supabase))) notFound();

  const { status } = await searchParams;
  const active = TABS.find((t) => t.key === status)?.key ?? 'pending';
  const organizers = await getOrganizersForReview(supabase, [active]);

  return (
    <main className={`container ${styles.page}`}>
      <h1 className={styles.title}>Organizer review</h1>
      <nav className={styles.tabs} aria-label="Status">
        {TABS.map((t) => (
          <Link key={t.key} href={`/admin/organizers?status=${t.key}`} className={t.key === active ? styles.tabActive : styles.tab}>
            {t.label}
          </Link>
        ))}
        <Link href="/admin/submissions" className={styles.tab}>
          Submissions →
        </Link>
      </nav>
      {organizers.length === 0 ? (
        <p className={styles.empty}>Nothing here.</p>
      ) : (
        <div className={styles.list}>
          {organizers.map((o) => (
            <AdminOrganizerCard key={o.id} organizer={o} />
          ))}
        </div>
      )}
    </main>
  );
}
