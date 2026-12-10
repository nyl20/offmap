'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { LockSimpleIcon } from '@phosphor-icons/react/ssr';

import { getBrowserSupabase } from '@/lib/supabase/client';
import { AuthInput } from './auth-input';
import { AuthCardHead } from './auth-shell';
import { ErrorNote } from './sign-in-experience';
import styles from './sign-in-experience.module.css';

export function ResetPasswordForm() {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password !== confirm) {
      setError('Those passwords don’t match.');
      return;
    }
    setLoading(true);
    try {
      const { error: updateError } = await getBrowserSupabase().auth.updateUser({ password });
      if (updateError) throw updateError;
      setDone(true);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong — try again.');
    } finally {
      setLoading(false);
    }
  }

  if (done) {
    return (
      <div className={styles.card}>
        <div className={styles.swap}>
          <AuthCardHead
            title="Password updated"
            subtitle="You’re signed in. Use your new password next time you sign in."
          />
          <button type="button" className={styles.submitButton} onClick={() => router.push('/')}>
            Continue
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.card}>
      <form className={styles.form} onSubmit={handleSubmit}>
        <AuthCardHead
          title="Set a new password"
          subtitle="Choose a new password for your account."
        />
        <AuthInput
          label="New password"
          type="password"
          icon={<LockSimpleIcon size={18} />}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
          minLength={6}
          aside={<span className={styles.accountTypeHint}>Min. 6 characters</span>}
          autoFocus
          required
        />
        <AuthInput
          label="Confirm new password"
          type="password"
          icon={<LockSimpleIcon size={18} />}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          autoComplete="new-password"
          minLength={6}
          required
        />
        {error ? <ErrorNote message={error} /> : null}
        <button type="submit" className={styles.submitButton} disabled={loading}>
          {loading ? 'Please wait…' : 'Update password'}
        </button>
      </form>
    </div>
  );
}
