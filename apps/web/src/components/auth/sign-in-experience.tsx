'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import {
  AtIcon,
  EnvelopeSimpleIcon,
  LockSimpleIcon,
  UserIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react/ssr';

import { getMyOrganizer } from '@offmap/db';
import { CATEGORY_IDS, MARKET_SLUGS, MARKETS, type MarketSlug, type OffmapCategory } from '@offmap/shared';

import { CategoryRanker } from '@/components/account/category-ranker';
import { ApplyExperience, type SignUpApplyOutcome } from '@/components/organizer/apply-experience';
import { SegmentedToggle } from '@/components/ui/segmented-toggle';
import { useMarket } from '@/lib/market-context';
import { saveOrganizerApplication, type OrganizerApplicationPayload } from '@/lib/organizer-application';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { AuthInput } from './auth-input';
import { AuthCardHead } from './auth-shell';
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


  function switchMode() {
    setEmailMode((mode) => (mode === 'sign-up' ? 'sign-in' : 'sign-up'));
    setSignUpStep('details');
    setError(null);
  }

  if (emailMode === 'forgot') {
    return (
      <div className={styles.card}>
        {resetSent ? (
          <div className={styles.swap} key="reset-sent">
            <AuthCardHead
              title="Check your email"
              subtitle={
                <>
                  If an account matches <strong>{identifier.trim()}</strong>, we’ve sent a link to reset your password.
                  It expires in an hour — open it on this device and browser. Don’t see it? Check your spam folder.
                </>
              }
            />
            <button type="button" className={styles.submitButton} onClick={backToSignIn}>
              Back to sign in
            </button>
          </div>
        ) : (
          <form className={`${styles.form} ${styles.swap}`} key="reset-form" onSubmit={handleForgotSubmit}>
            <AuthCardHead
              title="Reset your password"
              subtitle="Enter your email or username and we’ll email you a link to set a new password."
            />
            <AuthInput
              label="Email or username"
              icon={<EnvelopeSimpleIcon size={18} />}
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              autoComplete="username"
              autoFocus
              required
            />
            {error ? <ErrorNote message={error} /> : null}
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
        <form className={`${styles.form} ${styles.swap}`} key="categories" onSubmit={handleSubmit}>
          <AuthCardHead
            step="Step 2 of 2"
            title="What do you want to see first?"
            subtitle="Drag or use the arrows to rank categories — your top picks lead your home page and map filters. You can change this anytime in account settings."
          />
          <CategoryRanker value={categoryOrder} onChange={setCategoryOrder} />
          {error ? <ErrorNote message={error} /> : null}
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
        <div hidden={!showApplication} className={styles.applyWrap}>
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
    const signingUp = emailMode === 'sign-up';
    return (
      <div className={styles.card}>
        <form className={`${styles.form} ${styles.swap}`} key={emailMode} onSubmit={handleSubmit}>
          {signingUp ? (
            accountType === 'organizer' ? (
              <AuthCardHead
                title="Post your events on OFFMAP"
                subtitle="Create your account and apply in one go. Approved organizers post straight to the map and get a public page with their socials."
              />
            ) : (
              <AuthCardHead
                title="Create your account"
                subtitle="New art shows, museum exhibits, indie bookstores and artist debuts — saved to your own map."
              />
            )
          ) : (
            <AuthCardHead
              title="Sign in"
              subtitle="Save events and places, and pick up where you left off."
            />
          )}
          {signingUp ? (
            <>
              <div className={styles.field}>
                <span className={styles.fieldLabel}>I want to…</span>
                <SegmentedToggle
                  items={ACCOUNT_TYPE_ITEMS}
                  activeKey={accountType}
                  onChange={(key) => setAccountType(key as AccountType)}
                  className={styles.toggle}
                  aria-label="Account type"
                />
                <p className={styles.accountTypeHint}>
                  {accountType === 'organizer'
                    ? 'For promoters, artists, venues and businesses. Next you’ll answer a few questions about your events — we review every organizer before their events go live.'
                    : 'Save events and places, mark where you’ve been, and share photos.'}
                </p>
              </div>
              <AuthInput
                label="Username"
                icon={<AtIcon size={18} />}
                value={username}
                onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                minLength={3}
                maxLength={20}
                placeholder="3-20 lowercase letters, numbers, or _"
                autoComplete="username"
                required
              />
              <AuthInput
                label="Email"
                type="email"
                icon={<EnvelopeSimpleIcon size={18} />}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
                required
              />
              <div className={styles.field}>
                <span className={styles.fieldLabel}>Your city</span>
                <SegmentedToggle
                  items={CITY_ITEMS}
                  activeKey={defaultCity}
                  onChange={(key) => setPickedCity(key as MarketSlug)}
                  className={styles.toggle}
                  aria-label="Your city"
                />
                <p className={styles.accountTypeHint}>
                  OFFMAP opens to this city whenever you’re signed in. You can change it anytime in account settings.
                </p>
              </div>
            </>
          ) : (
            <AuthInput
              label="Email or username"
              icon={<UserIcon size={18} />}
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              autoComplete="username"
              required
            />
          )}
          <AuthInput
            label="Password"
            type="password"
            icon={<LockSimpleIcon size={18} />}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={6}
            autoComplete={signingUp ? 'new-password' : 'current-password'}
            aside={
              signingUp ? (
                <span className={styles.accountTypeHint}>Min. 6 characters</span>
              ) : (
                <button
                  type="button"
                  className={styles.forgotLink}
                  onClick={() => {
                    setEmailMode('forgot');
                    setResetSent(false);
                    setError(null);
                  }}
                >
                  Forgot password?
                </button>
              )
            }
            required
          />
          {error ? <ErrorNote message={error} /> : null}
          <button type="submit" className={styles.submitButton} disabled={loading}>
            {loading
              ? 'Please wait…'
              : signingUp
                ? accountType === 'organizer'
                  ? 'Next: your organizer application'
                  : 'Next: pick your categories'
                : 'Sign in'}
          </button>
          <p className={styles.switchRow}>
            {signingUp ? 'Already have an account?' : 'New to OFFMAP?'}
            <button type="button" className={styles.switchLink} onClick={switchMode}>
              {signingUp ? 'Sign in' : 'Create an account'}
            </button>
          </p>
        </form>
      </div>
    );
  }
}

/** Inline error callout used across the auth cards. */
export function ErrorNote({ message }: { message: string }) {
  return (
    <p className={styles.error} role="alert">
      <WarningCircleIcon size={16} weight="bold" />
      <span>{message}</span>
    </p>
  );
}
