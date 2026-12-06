import { redirect } from 'next/navigation';

import { FeedbackSubmitForm } from '@/components/feedback/feedback-submit-form';
import { getServerSupabase } from '@/lib/supabase/server';

import styles from './page.module.css';

export default async function NewFeedbackPage() {
  const supabase = await getServerSupabase();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect('/sign-in?next=/feedback/new');

  return (
    <main className="container">
      <div className={styles.hero}>
        <h1 className={styles.heroTitle}>Have an idea or found a bug?</h1>
        <p className={styles.heroSubtitle}>Pin it in the Town Square for others to upvote, or send it straight to the dev team.</p>
      </div>
      <FeedbackSubmitForm />
    </main>
  );
}
