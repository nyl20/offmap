import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getMyOrganizer, getMyOrganizerApplication } from '@offmap/db';

import { ApplyExperience } from '@/components/organizer/apply-experience';
import { applicationFromMetadata } from '@/lib/organizer-application';
import { getServerSupabase } from '@/lib/supabase/server';

import styles from '../page.module.css';

export const metadata: Metadata = { title: 'Become an organizer — OFFMAP' };

type PageProps = { searchParams: Promise<{ unfiled?: string }> };

export default async function OrganizerApplyPage({ searchParams }: PageProps) {
  const { unfiled } = await searchParams;
  const supabase = await getServerSupabase();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect('/sign-in?type=organizer&next=/organizer/apply');

  const [organizer, application] = await Promise.all([
    getMyOrganizer(supabase, data.user.id),
    getMyOrganizerApplication(supabase, data.user.id),
  ]);
  if (organizer?.status === 'approved' || organizer?.status === 'suspended') redirect('/account');

  const pending = organizer?.status === 'pending';
  // Answers sent with sign-up that the DB couldn't file (e.g. the page link
  // was taken in the meantime) — prefill so nothing has to be retyped.
  const prefill = organizer ? null : applicationFromMetadata(data.user.user_metadata);

  return (
    <main className="container">
      <div className={styles.hero}>
        <h1 className={styles.heroTitle}>
          {pending ? 'Edit your application' : prefill ? 'Finish your application' : 'Post your events on OFFMAP'}
        </h1>
        <p className={styles.heroSubtitle}>
          {pending
            ? 'Your application is in review. You can still update your answers.'
            : prefill
              ? unfiled
                ? 'Your account is set up, but we couldn’t file your application — your page link may have just been taken. Check your answers and submit again.'
                : 'We saved your answers from sign-up but couldn’t file them — check them and submit again.'
              : 'For promoters, artists, venues and businesses. Approved organizers post straight to the map, get a public page with their socials, and see who’s viewing, clicking and going.'}
        </p>
      </div>
      <ApplyExperience
        userId={data.user.id}
        email={data.user.email ?? null}
        organizer={organizer}
        application={application}
        prefill={prefill}
      />
    </main>
  );
}
