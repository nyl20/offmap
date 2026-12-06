'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

import { CATEGORY_IDS, type OffmapCategory } from '@offmap/shared';

import { CategoryRanker } from '@/components/account/category-ranker';
import { SegmentedToggle } from '@/components/ui/segmented-toggle';
import { getBrowserSupabase } from '@/lib/supabase/client';
import styles from './sign-in-experience.module.css';

type EmailMode = 'sign-in' | 'sign-up';
type AccountType = 'explorer' | 'organizer';
/** Explorer sign-up is two steps: account details, then ranking categories. */
type SignUpStep = 'details' | 'categories';

const ACCOUNT_TYPE_ITEMS = [
  { key: 'explorer', label: 'Find events' },
  { key: 'organizer', label: 'Post events' },
];

type SignInExperienceProps = {
  next: string;
  initialError?: string | null;
  /** Open straight into sign-up with this account type (e.g. from "/sign-in?type=organizer"). */
  initialAccountType?: AccountType | null;
};

const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;

export function SignInExperience({ next, initialError = null, initialAccountType = null }: SignInExperienceProps) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(initialError);
  const [loading, setLoading] = useState(false);

  const [emailMode, setEmailMode] = useState<EmailMode>(initialAccountType ? 'sign-up' : 'sign-in');
  const [accountType, setAccountType] = useState<AccountType>(initialAccountType ?? 'explorer');
  const [identifier, setIdentifier] = useState(''); // sign-in: email or username
  const [username, setUsername] = useState(''); // sign-up only
  const [email, setEmail] = useState(''); // sign-up only
  const [password, setPassword] = useState('');
  const [signUpStep, setSignUpStep] = useState<SignUpStep>('details');
  const [categoryOrder, setCategoryOrder] = useState<OffmapCategory[]>([...CATEGORY_IDS]);

  function goToNext() {
    router.push(next);
    router.refresh();
  }

  async function handleSubmit(e: Pick<FormEvent, 'preventDefault'>, opts: { skipRanking?: boolean } = {}) {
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

        // Explorers rank categories before the account is created; organizers
        // go straight on to their application (they can rank later in
        // account settings).
        if (accountType === 'explorer' && signUpStep === 'details') {
          setSignUpStep('categories');
          return;
        }

        // Only stored when the user actually changed something — an
        // untouched list means "no preference", which keeps them on the
        // canonical order as it evolves.
        const ranked =
          accountType === 'explorer' && !opts.skipRanking && categoryOrder.some((id, i) => id !== CATEGORY_IDS[i])
            ? categoryOrder
            : undefined;

        const { error: signUpError } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          // account_type only routes the new user to the organizer
          // application; it grants nothing (organizer status is admin-set
          // on the organizers table). category_order is copied into
          // profiles.category_order by the handle_new_user() trigger.
          options: { data: { username, account_type: accountType, ...(ranked ? { category_order: ranked } : {}) } },
        });
        if (signUpError) throw signUpError;
        if (accountType === 'organizer') {
          router.push('/organizer/apply');
          router.refresh();
        } else {
          goToNext();
        }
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

  if (emailMode === 'sign-up' && signUpStep === 'categories') {
    return (
      <div className={styles.card}>
        <form className={styles.form} onSubmit={handleSubmit}>
          <div className={styles.stepHead}>
            <span className={styles.stepEyebrow}>Step 2 of 2</span>
            <h2 className={styles.stepTitle}>What do you want to see first?</h2>
            <p className={styles.hint}>
              Drag or use the arrows to rank categories — your top picks lead your home page and map filters. You can
              change this anytime in account settings.
            </p>
          </div>
          <CategoryRanker value={categoryOrder} onChange={setCategoryOrder} />
          {error ? <p className={styles.error}>{error}</p> : null}
          <button type="submit" className={styles.submitButton} disabled={loading}>
            {loading ? 'Please wait…' : 'Create account'}
          </button>
          <div className={styles.stepFooter}>
            <button
              type="button"
              className={styles.linkButton}
              onClick={() => {
                setSignUpStep('details');
                setError(null);
              }}
              disabled={loading}
            >
              ← Back
            </button>
            <button
              type="button"
              className={styles.linkButton}
              onClick={(e) => handleSubmit(e, { skipRanking: true })}
              disabled={loading}
            >
              Skip for now
            </button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className={styles.card}>
      <form className={styles.form} onSubmit={handleSubmit}>
        {emailMode === 'sign-up' ? (
          <>
            <div className={styles.field}>
              <span>I want to…</span>
              <SegmentedToggle
                items={ACCOUNT_TYPE_ITEMS}
                activeKey={accountType}
                onChange={(key) => setAccountType(key as AccountType)}
                aria-label="Account type"
              />
              <p className={styles.accountTypeHint}>
                {accountType === 'organizer'
                  ? 'For promoters, artists, venues and businesses. After sign-up you’ll fill out a short application — we review every organizer before their events go live.'
                  : 'Save events and places, mark where you’ve been, and share photos.'}
              </p>
            </div>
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
          {loading
            ? 'Please wait…'
            : emailMode === 'sign-up'
              ? accountType === 'organizer'
                ? 'Create account & apply'
                : 'Next: pick your categories'
              : 'Sign in'}
        </button>
        <button
          type="button"
          className={styles.linkButton}
          onClick={() => {
            setEmailMode((mode) => (mode === 'sign-up' ? 'sign-in' : 'sign-up'));
            setSignUpStep('details');
            setError(null);
          }}
        >
          {emailMode === 'sign-up' ? 'Already have an account? Sign in' : "Don't have an account? Create one"}
        </button>
      </form>
    </div>
  );
}
