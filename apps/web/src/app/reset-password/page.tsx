import Link from 'next/link';

import { ResetPasswordForm } from '@/components/auth/reset-password-form';
import { getServerSupabase } from '@/lib/supabase/server';
import styles from '../sign-in/page.module.css';
import cardStyles from '@/components/auth/sign-in-experience.module.css';

// Landing page for the emailed reset link. /auth/callback has already
// exchanged the link for a session by the time we get here, so "no user"
// means the link was never used, expired, or opened in a different browser.
export default async function ResetPasswordPage() {
  const supabase = await getServerSupabase();
  const { data } = await supabase.auth.getUser();

  return (
    <main className="container">
      <div className={styles.hero}>
        <h1 className={styles.heroTitle}>Set a new password</h1>
        <p className={styles.heroSubtitle}>
          {data.user ? 'Choose a new password for your account.' : 'This reset link is no longer valid.'}
        </p>
      </div>
      {data.user ? (
        <ResetPasswordForm />
      ) : (
        <div className={cardStyles.card}>
          <p className={cardStyles.hint}>
            Reset links expire after an hour, can only be used once, and need to be opened in the same browser you
            requested them from.
          </p>
          <Link href="/sign-in?mode=forgot" className={`${cardStyles.submitButton} ${cardStyles.buttonLink}`}>
            Send a new link
          </Link>
        </div>
      )}
    </main>
  );
}
