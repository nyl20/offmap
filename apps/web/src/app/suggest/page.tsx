import { redirect } from 'next/navigation';

import { SuggestExperience } from '@/components/suggest/suggest-experience';
import { getServerSupabase } from '@/lib/supabase/server';

import styles from './page.module.css';

export default async function SuggestPage() {
  const supabase = await getServerSupabase();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect('/sign-in?next=/suggest');

  return (
    <main className="container">
      <div className={styles.hero}>
        <h1 className={styles.heroTitle}>Know about an event? Put it on the map!</h1>
        <p className={styles.heroSubtitle}>
          Share a lead, flyer, link, or rumor so someone nearby can check it out.
        </p>
      </div>
      <SuggestExperience />
    </main>
  );
}
