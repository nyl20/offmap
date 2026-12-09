'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

import { getMyOrganizer } from '@offmap/db';
import { CATEGORY_IDS, MARKET_SLUGS, MARKETS, type MarketSlug, type OffmapCategory } from '@offmap/shared';

import { CategoryRanker } from '@/components/account/category-ranker';
import { ApplyExperience, type SignUpApplyOutcome } from '@/components/organizer/apply-experience';
import { SegmentedToggle } from '@/components/ui/segmented-toggle';
import { useMarket } from '@/lib/market-context';
import { saveOrganizerApplication, type OrganizerApplicationPayload } from '@/lib/organizer-application';
import { getBrowserSupabase } from '@/lib/supabase/client';
import styles from './sign-in-experience.module.css';

type EmailMode = 'sign-in' | 'sign-up' | 'forgot';
type AccountType = 'explorer' | 'organizer';
/**
 * After account details, explorers rank categories and organizers fill out
 * their application — both before the account is created, so nobody has to
 * sign in again to finish (with email confirmation on there's no session
 * until they click the link).
 */
type SignUpStep = 'details' | 'categories' | 'application';

const ACCOUNT_TYPE_ITEMS = [
  { key: 'explorer', label: 'Find events' },
  { key: 'organizer', label: 'Post events' },
];

type SignInExperienceProps = {
  next: string;
  initialError?: string | null;
  /** Open straight into sign-up with this account type (e.g. from "/sign-in?type=organizer"). */
  initialAccountType?: AccountType | null;
  /** Open straight into the "forgot password" form (e.g. after an expired reset link). */
  initialForgot?: boolean;
};

const CITY_ITEMS = MARKET_SLUGS.map((slug) => ({ key: slug, label: MARKETS[slug].displayName }));

const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;

export function SignInExperience({
  next,
  initialError = null,
  initialAccountType = null,
  initialForgot = false,
}: SignInExperienceProps) {
  const router = useRouter();
  const { market } = useMarket();
  const [error, setError] = useState<string | null>(initialError);
  const [loading, setLoading] = useState(false);

  const [emailMode, setEmailMode] = useState<EmailMode>(
    initialForgot ? 'forgot' : initialAccountType ? 'sign-up' : 'sign-in'
  );
  const [accountType, setAccountType] = useState<AccountType>(initialAccountType ?? 'explorer');
  const [identifier, setIdentifier] = useState(''); // sign-in: email or username
  const [username, setUsername] = useState(''); // sign-up only
  const [email, setEmail] = useState(''); // sign-up only
  const [password, setPassword] = useState('');
  // Sign-up only. Starts on whatever city the visitor is browsing until they
  // pick one; saved as profiles.default_market (see 20261211000000).
  const [pickedCity, setPickedCity] = useState<MarketSlug | null>(null);
  const defaultCity = pickedCity ?? market;
  const [signUpStep, setSignUpStep] = useState<SignUpStep>('details');
  const [categoryOrder, setCategoryOrder] = useState<OffmapCategory[]>([...CATEGORY_IDS]);
  const [resetSent, setResetSent] = useState(false);
  // The application form mounts on first visit and then stays mounted (just
  // hidden) so going back to fix account details doesn't wipe the answers.
  const [applicationStarted, setApplicationStarted] = useState(false);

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

        // Organizers can rank categories later in account settings.
        if (signUpStep === 'details') {
          if (accountType === 'organizer') {
            setApplicationStarted(true);
            setSignUpStep('application');
          } else {
            setSignUpStep('categories');
          }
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
          // category_order and default_market are copied into profiles by
          // the handle_new_user() trigger.
          options: {
            data: {
              username,
              account_type: 'explorer',
              default_market: defaultCity,
              ...(ranked ? { category_order: ranked } : {}),
            },
          },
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

        const { error: signInError } = await supabase.auth.signInWithPassword({
          email: loginEmail,
          password,
        });
        if (signInError) throw signInError;
        goToNext();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong — try again.');
    } finally {
      setLoading(false);
    }
  }

  // Creates the organizer account with the application attached. Errors
  // propagate to ApplyExperience, which shows them on its last step.
  async function submitOrganizerSignUp(payload: OrganizerApplicationPayload): Promise<SignUpApplyOutcome> {
    const supabase = getBrowserSupabase();
    const { data: taken } = await supabase.from('profiles').select('id').eq('username', username).maybeSingle();
    if (taken) throw new Error('That username was just taken — go back to Account and pick another.');

    const { data, error: signUpError } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      options: {
        emailRedirectTo: `${window.location.origin}/auth/callback?next=/account`,
        // account_type grants nothing (organizer status is admin-set on the
        // organizers table). handle_new_user() files organizer_application
        // as a pending organizer + application, then drops it from the
        // metadata — see 20261210000000_organizer_signup_application.sql.
        data: {
          username,
          account_type: 'organizer',
          default_market: defaultCity,
          organizer_application: payload,
        },
      },
    });
    if (signUpError) throw signUpError;

    // Email confirmation on: no session yet, but the trigger already filed it.
    if (!data.session || !data.user) return { kind: 'confirm-email', email: email.trim() };

    // Signed in straight away. If the trigger didn't file it (migration not
    // applied yet, or the page link got taken meanwhile), write it now.
    const filed = await getMyOrganizer(supabase, data.user.id).catch(() => null);
    if (!filed) {
      try {
        await saveOrganizerApplication(supabase, data.user.id, payload);
        await supabase.auth.updateUser({
          data: { organizer_application: null },
        });
      } catch {
        // The account exists now, so retrying sign-up won't work —
        // /organizer/apply prefills from the metadata and shows the error.
        router.push('/organizer/apply?unfiled=1');
        router.refresh();
        return { kind: 'redirecting' };
      }
    }
    router.refresh();
    return { kind: 'filed' };
  }

  async function handleForgotSubmit(e: FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const supabase = getBrowserSupabase();
    try {
      let resetEmail = identifier.trim();
      if (!resetEmail.includes('@')) {
        const { data: resolvedEmail } = await supabase.rpc('get_email_for_username', {
          lookup_username: resetEmail.toLowerCase(),
        });
        resetEmail = resolvedEmail ?? '';
      }

      // An unknown username/email still lands on the same "check your inbox"
      // screen, so this form can't be used to probe which accounts exist.
      if (resetEmail) {
        // The emailed link goes through Supabase's verify endpoint, then to
        // /auth/callback, which exchanges the code for a (recovery) session
        // and forwards to /reset-password to pick a new password.
        const { error: resetError } = await supabase.auth.resetPasswordForEmail(resetEmail, {
          redirectTo: `${window.location.origin}/auth/callback?next=/reset-password`,
        });
        // Rate limiting is the one error worth surfacing; anything else
        // (e.g. no such user) is swallowed for the reason above.
        if (resetError && resetError.status === 429) {
          throw new Error('Too many reset requests — wait a minute and try again.');
        }
      }
      setResetSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong — try again.');
    } finally {
      setLoading(false);
    }
  }

  function backToSignIn() {
    setEmailMode('sign-in');
    setResetSent(false);
    setError(null);
  }

  if (emailMode === 'forgot') {
    return (
      <div className={styles.card}>
        {resetSent ? (
          <div className={styles.form}>
            <div className={styles.stepHead}>
              <h2 className={styles.stepTitle}>Check your email</h2>
              <p className={styles.hint}>
                If an account matches <strong>{identifier.trim()}</strong>, we’ve sent a link to reset your password. It
                expires in an hour — open it on this device and browser. Don’t see it? Check your spam folder.
              </p>
            </div>
            <button type="button" className={styles.linkButton} onClick={backToSignIn}>
              ← Back to sign in
            </button>
          </div>
        ) : (
          <form className={styles.form} onSubmit={handleForgotSubmit}>
            <div className={styles.stepHead}>
              <h2 className={styles.stepTitle}>Reset your password</h2>
              <p className={styles.hint}>
                Enter your email or username and we’ll email you a link to set a new password.
              </p>
            </div>
            <label className={styles.field}>
              <span>Email or username</span>
              <input
                type="text"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                className={styles.input}
                autoComplete="username"
                autoFocus
                required
              />
            </label>
            {error ? <p className={styles.error}>{error}</p> : null}
            <button type="submit" className={styles.submitButton} disabled={loading}>
              {loading ? 'Please wait…' : 'Send reset link'}
            </button>
            <button type="button" className={styles.linkButton} onClick={backToSignIn}>
              ← Back to sign in
            </button>
          </form>
        )}
      </div>
    );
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

  const organizerSignUp = emailMode === 'sign-up' && accountType === 'organizer';
  const showApplication = organizerSignUp && signUpStep === 'application';

  return (
    <>
      {organizerSignUp && applicationStarted ? (
        <div hidden={!showApplication}>
          <ApplyExperience
            userId={null}
            email={email.trim() || null}
            organizer={null}
            application={null}
            signUp={{
              onBack: () => {
                setSignUpStep('details');
                setError(null);
              },
              onSubmit: submitOrganizerSignUp,
            }}
          />
        </div>
      ) : null}
      {showApplication ? null : renderDetails()}
    </>
  );

  function renderDetails() {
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
                    ? 'For promoters, artists, venues and businesses. Next you’ll answer a few questions about your events — we review every organizer before their events go live.'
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
              <div className={styles.field}>
                <span>Your city</span>
                <SegmentedToggle
                  items={CITY_ITEMS}
                  activeKey={defaultCity}
                  onChange={(key) => setPickedCity(key as MarketSlug)}
                  aria-label="Your city"
                />
                <p className={styles.accountTypeHint}>
                  OFFMAP opens to this city whenever you’re signed in. You can change it anytime in account settings.
                </p>
              </div>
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
          {emailMode === 'sign-in' ? (
            <button
              type="button"
              className={`${styles.linkButton} ${styles.forgotLink}`}
              onClick={() => {
                setEmailMode('forgot');
                setResetSent(false);
                setError(null);
              }}
            >
              Forgot password?
            </button>
          ) : null}
          {error ? <p className={styles.error}>{error}</p> : null}
          <button type="submit" className={styles.submitButton} disabled={loading}>
            {loading
              ? 'Please wait…'
              : emailMode === 'sign-up'
                ? accountType === 'organizer'
                  ? 'Next: your organizer application'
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
}
