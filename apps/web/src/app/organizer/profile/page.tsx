import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getMyOrganizer } from '@offmap/db';

import { ProfileEditor } from '@/components/organizer/profile-editor';
import { getServerSupabase } from '@/lib/supabase/server';

import styles from '../page.module.css';

export const metadata: Metadata = { title: 'Organizer profile — OFFMAP' };

export default async function OrganizerProfilePage() {
  const supabase = await getServerSupabase();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect('/sign-in?next=/organizer/profile');

  const organizer = await getMyOrganizer(supabase, data.user.id);
  if (!organizer || organizer.status === 'rejected') redirect('/organizer/apply');

  return (
    <main className="container">
      <Link href="/account" className={styles.back}>
        ← Dashboard
      </Link>
      <div className={styles.hero} style={{ paddingTop: 12 }}>
        <h1 className={styles.heroTitle}>Your organizer page</h1>
        <p className={styles.heroSubtitle}>How you show up on OFFMAP — on your page and next to every event you post.</p>
      </div>
      <ProfileEditor organizer={organizer} userId={data.user.id} />
    </main>
  );
}
