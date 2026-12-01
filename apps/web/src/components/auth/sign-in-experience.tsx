'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

import { getBrowserSupabase } from '@/lib/supabase/client';
import styles from './sign-in-experience.module.css';

type EmailMode = 'sign-in' | 'sign-up';

type SignInExperienceProps = {
  next: string;
  initialError?: string | null;
};

const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;

export function SignInExperience({ next, initialError = null }: SignInExperienceProps) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(initialError);
  const [loading, setLoading] = useState(false);

  const [emailMode, setEmailMode] = useState<EmailMode>('sign-in');
  const [identifier, setIdentifier] = useState(''); // sign-in: email or username
  const [username, setUsername] = useState(''); // sign-up only
  const [email, setEmail] = useState(''); // sign-up only
  const [password, setPassword] = useState('');

  function goToNext() {
    router.push(next);
    router.refresh();
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const supabase = getBrowserSupabase();
    try {
      if (emailMode === 'sign-up') {
        if (!USERNAME_PATTERN.test(username)) {
          throw new Error('Usernames are 3-20 characters: lowercase letters, numbers, or underscores.');
        }

        const { data: existing } = await supabase.from('profiles').select('id').eq('username', username).maybeSingle();
        if (existing) throw new Error('That username is taken — try another.');

        const { error: signUpError } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: { data: { username } },
        });
        if (signUpError) throw signUpError;
        goToNext();
      } else {
        let loginEmail = identifier.trim();
        if (!loginEmail.includes('@')) {
          const { data: resolvedEmail } = await supabase.rpc('get_email_for_username', {
            lookup_username: loginEmail,
          });
          if (!resolvedEmail) throw new Error('Invalid login credentials');
          loginEmail = resolvedEmail;
        }

        const { error: signInError } = await supabase.auth.signInWithPassword({ email: loginEmail, password });
        if (signInError) throw signInError;
        goToNext();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong — try again.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className={styles.card}>
      <form className={styles.form} onSubmit={handleSubmit}>
        {emailMode === 'sign-up' ? (
          <>
            <label className={styles.field}>
              <span>Username</span>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                className={styles.input}
                minLength={3}
                maxLength={20}
                placeholder="3-20 lowercase letters, numbers, or _"
                required
              />
            </label>
            <label className={styles.field}>
              <span>Email</span>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={styles.input}
                required
              />
            </label>
          </>
        ) : (
          <label className={styles.field}>
            <span>Email or username</span>
            <input
              type="text"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              className={styles.input}
              required
            />
          </label>
        )}
        <label className={styles.field}>
          <span>Password</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={styles.input}
            minLength={6}
            required
          />
        </label>
        {error ? <p className={styles.error}>{error}</p> : null}
        <button type="submit" className={styles.submitButton} disabled={loading}>
          {loading ? 'Please wait…' : emailMode === 'sign-up' ? 'Create account' : 'Sign in'}
        </button>
        <button
          type="button"
          className={styles.linkButton}
          onClick={() => {
            setEmailMode((mode) => (mode === 'sign-up' ? 'sign-in' : 'sign-up'));
            setError(null);
          }}
        >
          {emailMode === 'sign-up' ? 'Already have an account? Sign in' : "Don't have an account? Create one"}
        </button>
      </form>
    </div>
  );
}
