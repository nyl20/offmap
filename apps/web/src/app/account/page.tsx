import { redirect } from 'next/navigation';
import { getMyOrganizer, getMyOrganizerApplication } from '@offmap/db';

import { ProfileExperience } from '@/components/account/profile-experience';
import { getServerSupabase } from '@/lib/supabase/server';

import styles from './page.module.css';

export default async function AccountPage() {
  const supabase = await getServerSupabase();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect('/sign-in?next=/account');

  // Organizer status comes from the organizers table (admin-controlled).
  // user_metadata.account_type only says the user picked "Post events" at
  // sign-up, which is used to nudge them to finish the application.
  const organizer = await getMyOrganizer(supabase, data.user.id).catch(() => null);
  const application =
    organizer && organizer.status !== 'approved'
      ? await getMyOrganizerApplication(supabase, data.user.id).catch(() => null)
      : null;

  return (
    <main className={`container ${styles.page}`}>
      <ProfileExperience
        email={data.user.email ?? null}
        phone={data.user.phone ?? null}
        organizer={organizer}
        wantsOrganizer={data.user.user_metadata?.account_type === 'organizer'}
        reviewNote={application?.review_note ?? null}
      />
    </main>
  );
}
