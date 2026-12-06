import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getMyOrganizer, getMyOrganizerApplication } from '@offmap/db';

import { ApplyExperience } from '@/components/organizer/apply-experience';
import { getServerSupabase } from '@/lib/supabase/server';

import styles from '../page.module.css';

export const metadata: Metadata = { title: 'Become an organizer — OFFMAP' };

export default async function OrganizerApplyPage() {
  const supabase = await getServerSupabase();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect('/sign-in?type=organizer&next=/organizer/apply');

  const [organizer, application] = await Promise.all([
    getMyOrganizer(supabase, data.user.id),
    getMyOrganizerApplication(supabase, data.user.id),
  ]);
  if (organizer?.status === 'approved' || organizer?.status === 'suspended') redirect('/account');

  const pending = organizer?.status === 'pending';

  return (
    <main className="container">
      <div className={styles.hero}>
        <h1 className={styles.heroTitle}>{pending ? 'Edit your application' : 'Post your events on OFFMAP'}</h1>
        <p className={styles.heroSubtitle}>
          {pending
            ? 'Your application is in review. You can still update your answers.'
            : 'For promoters, artists, venues and businesses. Approved organizers post straight to the map, get a public page with their socials, and see who’s viewing, clicking and going.'}
        </p>
      </div>
      <ApplyExperience
        userId={data.user.id}
        email={data.user.email ?? null}
        organizer={organizer}
        application={application}
      />
    </main>
  );
}
