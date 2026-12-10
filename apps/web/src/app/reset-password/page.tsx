import Link from 'next/link';

import { AuthCardHead, AuthStage } from '@/components/auth/auth-shell';
import { ResetPasswordForm } from '@/components/auth/reset-password-form';
import cardStyles from '@/components/auth/sign-in-experience.module.css';
import { getServerSupabase } from '@/lib/supabase/server';

// Landing page for the emailed reset link. /auth/callback has already
// exchanged the link for a session by the time we get here, so "no user"
// means the link was never used, expired, or opened in a different browser.
export default async function ResetPasswordPage() {
  const supabase = await getServerSupabase();
  const { data } = await supabase.auth.getUser();

  return (
    <AuthStage>
      {data.user ? (
        <ResetPasswordForm />
      ) : (
        <div className={cardStyles.card}>
          <AuthCardHead
            title="This reset link is no longer valid"
            subtitle="Reset links expire after an hour, can only be used once, and need to be opened in the same browser you requested them from."
          />
          <Link href="/sign-in?mode=forgot" className={`${cardStyles.submitButton} ${cardStyles.buttonLink}`}>
            Send a new link
          </Link>
        </div>
      )}
    </AuthStage>
  );
}
