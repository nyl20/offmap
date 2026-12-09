'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

import { getBrowserSupabase } from '@/lib/supabase/client';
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
        <div className={styles.stepHead}>
          <h2 className={styles.stepTitle}>Password updated</h2>
          <p className={styles.hint}>You’re signed in. Use your new password next time you sign in.</p>
        </div>
        <button type="button" className={styles.submitButton} onClick={() => router.push('/')}>
          Continue
        </button>
      </div>
    );
  }

  return (
    <div className={styles.card}>
      <form className={styles.form} onSubmit={handleSubmit}>
        <label className={styles.field}>
          <span>New password</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={styles.input}
            autoComplete="new-password"
            minLength={6}
            autoFocus
            required
          />
        </label>
        <label className={styles.field}>
          <span>Confirm new password</span>
          <input
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            className={styles.input}
            autoComplete="new-password"
            minLength={6}
            required
          />
        </label>
        {error ? <p className={styles.error}>{error}</p> : null}
        <button type="submit" className={styles.submitButton} disabled={loading}>
          {loading ? 'Please wait…' : 'Update password'}
        </button>
      </form>
    </div>
  );
}
