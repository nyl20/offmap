'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type AudienceSize, type EventFrequency, type OrganizerApplicationRow, type OrganizerRow } from '@offmap/db';
import {
  AUDIENCE_SIZE_OPTIONS,
  EVENT_FREQUENCY_OPTIONS,
  TICKETING_PLATFORM_OPTIONS,
  normalizeSocialUrl,
} from '@offmap/shared';

import { getBrowserSupabase } from '@/lib/supabase/client';
import {
  isOrganizerSlugAvailable,
  saveOrganizerApplication,
  type OrganizerApplicationPayload,
} from '@/lib/organizer-application';
import {
  CategoryChips,
  ProfileBasicsFields,
  SocialFields,
  profileDraftFrom,
  socialColumns,
  validateProfileBasics,
  type ProfileDraft,
} from './organizer-fields';
import styles from './organizer-form.module.css';

/** What happened when a sign-up-mode application was submitted. */
export type SignUpApplyOutcome =
  | { kind: 'filed' }
  /** Email confirmation is on: the application is filed, the account isn't active yet. */
  | { kind: 'confirm-email'; email: string }
  /** The account exists but the application couldn't be filed; navigating to /organizer/apply. */
  | { kind: 'redirecting' };

type ApplyExperienceProps = {
  /** null in sign-up mode — the account doesn't exist yet. */
  userId: string | null;
  email: string | null;
  organizer: OrganizerRow | null;
  application: OrganizerApplicationRow | null;
  /** Answers sent with sign-up that never got filed; prefills the form. */
  prefill?: OrganizerApplicationPayload | null;
  /**
   * Sign-up mode (rendered by the sign-in page after the account details
   * step): Back on the first step returns to account details, and submit
   * hands the answers to onSubmit, which creates the account with them.
   */
  signUp?: {
    onBack: () => void;
    onSubmit: (payload: OrganizerApplicationPayload) => Promise<SignUpApplyOutcome>;
  };
};

const STEPS = ['About you', 'What you’ll post', 'Links & verification'];

// Three-step organizer application. Questions follow what approval-gated
// event platforms ask promoters: who you are, what/how often/how big you
// run, where you're already visible (socials), and proof you've done it
// before (past event links) — plus private contact details so a reviewer
// can verify by DM or email. Contact details never appear publicly
// (organizer_applications is owner + admin only).
export function ApplyExperience({
  userId,
  email,
  organizer,
  application: savedApplication,
  prefill,
  signUp,
}: ApplyExperienceProps) {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [done, setDone] = useState<SignUpApplyOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);

  // Prefill only seeds the fields; it isn't a saved row.
  const seedOrganizer = organizer ?? ((prefill?.organizer ?? null) as OrganizerRow | null);
  const application = savedApplication ?? ((prefill?.application ?? null) as OrganizerApplicationRow | null);

  const [profile, setProfile] = useState<ProfileDraft>(() => profileDraftFrom(seedOrganizer));
  const patchProfile = (p: Partial<ProfileDraft>) => setProfile((prev) => ({ ...prev, ...p }));

  const [frequency, setFrequency] = useState<EventFrequency | ''>(application?.event_frequency ?? '');
  const [audience, setAudience] = useState<AudienceSize | ''>(application?.typical_audience_size ?? '');
  const [venueRelationship, setVenueRelationship] = useState(application?.venue_relationship ?? '');
  const [platforms, setPlatforms] = useState<string[]>(application?.ticketing_platforms ?? []);
  const [pastLinks, setPastLinks] = useState<string[]>(() => {
    const links = application?.past_event_links ?? [];
    return [links[0] ?? '', links[1] ?? '', links[2] ?? ''];
  });
  const [contactEmail, setContactEmail] = useState(application?.contact_email ?? email ?? '');
  const [contactPhone, setContactPhone] = useState(application?.contact_phone ?? '');
  const [anythingElse, setAnythingElse] = useState(application?.anything_else ?? '');
  const [agreed, setAgreed] = useState(Boolean(application?.agreed_guidelines_at));

  const resubmitting = organizer?.status === 'rejected';

  function validateStep(i: number): string | null {
    if (i === 0) return validateProfileBasics(profile);
    if (i === 1) {
      if (profile.categories.length === 0) return 'Pick at least one kind of event you’ll post.';
      if (!frequency) return 'How often do you put on events?';
      if (!audience) return 'Roughly how big are your events?';
      return null;
    }
    try {
      const s = socialColumns(profile.socials);
      if (!s.instagram_handle && !s.tiktok_handle && !s.website_url) {
        return 'Add at least one of Instagram, TikTok or a website so we can verify you.';
      }
    } catch (err) {
      return err instanceof Error ? err.message : 'Check your links.';
    }
    if (pastLinks.some((l) => l.trim() && !normalizeSocialUrl(l)))
      return 'One of your past-event links isn’t a valid web address.';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contactEmail.trim())) return 'Add an email we can reach you at.';
    if (!agreed) return 'Please agree to the organizer guidelines.';
    return null;
  }

  // Pending organizers' links are invisible to other users, so ask the DB
  // before moving on instead of failing at the very end.
  async function slugProblem(): Promise<string | null> {
    if (organizer && profile.slug === organizer.slug) return null;
    const free = await isOrganizerSlugAvailable(getBrowserSupabase(), profile.slug);
    return free ? null : 'That page link is taken — try another.';
  }

  async function next() {
    let problem = validateStep(step);
    if (!problem && step === 0) {
      setChecking(true);
      problem = await slugProblem();
      setChecking(false);
    }
    setError(problem);
    if (!problem) setStep((s) => s + 1);
  }

  function buildPayload(): OrganizerApplicationPayload {
    return {
      organizer: {
        display_name: profile.displayName.trim(),
        slug: profile.slug,
        organizer_type: profile.organizerType || 'other',
        bio: profile.bio.trim() || null,
        categories: profile.categories,
        avatar_path: profile.avatarPath,
        ...socialColumns(profile.socials),
      },
      application: {
        contact_email: contactEmail.trim(),
        contact_phone: contactPhone.trim() || null,
        event_frequency: frequency || null,
        typical_audience_size: audience || null,
        ticketing_platforms: platforms,
        past_event_links: pastLinks.map((l) => normalizeSocialUrl(l)).filter((l): l is string => Boolean(l)),
        venue_relationship: venueRelationship.trim() || null,
        anything_else: anythingElse.trim() || null,
        agreed_guidelines_at: savedApplication?.agreed_guidelines_at ?? new Date().toISOString(),
      },
    };
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    for (let i = 0; i < STEPS.length; i++) {
      const problem = validateStep(i);
      if (problem) {
        setStep(i);
        setError(problem);
        return;
      }
    }
    setSaving(true);
    setError(null);
    try {
      const payload = buildPayload();
      if (signUp) {
        const outcome = await signUp.onSubmit(payload);
        if (outcome.kind !== 'redirecting') setDone(outcome);
      } else if (userId) {
        await saveOrganizerApplication(getBrowserSupabase(), userId, payload, {
          resubmitting,
        });
        setDone({ kind: 'filed' });
        router.refresh();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit — try again.');
    } finally {
      setSaving(false);
    }
  }

  if (done?.kind === 'confirm-email') {
    return (
      <div className={styles.card}>
        <p className={styles.doneTitle}>Application sent — now confirm your email 🎉</p>
        <p className={styles.doneBody}>
          Thanks, {profile.displayName.trim()}. We’ve sent a confirmation link to <strong>{done.email}</strong> — open
          it to activate your account (check spam if it’s not there). Your application is already in the queue: we
          review every organizer by hand, usually within two days, and may reach out on Instagram or by email to confirm
          it’s you.
        </p>
        <div className={styles.actions}>
          <Link href="/discover" className={styles.primaryButton}>
            Explore the map meanwhile
          </Link>
        </div>
      </div>
    );
  }

  if (done) {
    return (
      <div className={styles.card}>
        <p className={styles.doneTitle}>Application sent 🎉</p>
        <p className={styles.doneBody}>
          Thanks, {profile.displayName.trim()}. We review every organizer by hand — usually within two days — and may
          reach out on Instagram or by email to confirm it’s you. You’ll see your organizer dashboard on your account
          page as soon as you’re approved.
        </p>
        <div className={styles.actions}>
          <Link href="/account" className={styles.primaryButton}>
            Go to my account
          </Link>
          <Link href="/discover" className={styles.linkButton}>
            Explore the map meanwhile
          </Link>
        </div>
      </div>
    );
  }

  // Sign-up shows the (finished) account step first so the flow reads as one.
  const stepLabels = signUp ? ['Account', ...STEPS] : STEPS;
  const stepOffset = signUp ? 1 : 0;

  return (
    <form className={styles.card} onSubmit={submit} noValidate>
      <ol className={styles.steps}>
        {stepLabels.map((label, i) => {
          const s = i - stepOffset;
          return (
            <li key={label} className={s === step ? styles.stepActive : s < step ? styles.stepDone : undefined}>
              <span className={styles.stepNum}>{i + 1}</span>
              {label}
            </li>
          );
        })}
      </ol>

      {resubmitting && application?.review_note ? (
        <p className={styles.notice}>
          <strong>Reviewer note:</strong> {application.review_note}
        </p>
      ) : null}

      {step === 0 ? (
        <>
          <h2 className={styles.sectionTitle}>About you</h2>
          <p className={styles.sectionIntro}>This is your public organizer profile — you can change it any time.</p>
          <ProfileBasicsFields draft={profile} onChange={patchProfile} userId={userId} />
        </>
      ) : null}

      {step === 1 ? (
        <>
          <h2 className={styles.sectionTitle}>What you’ll post</h2>
          <p className={styles.sectionIntro}>Helps us put your events in front of the right people.</p>

          <div className={styles.field}>
            <span>Kinds of events* (up to 5)</span>
            <CategoryChips value={profile.categories} onChange={(categories) => patchProfile({ categories })} max={5} />
          </div>

          <div className={styles.row}>
            <label className={styles.field}>
              <span>How often?*</span>
              <select
                className={styles.input}
                value={frequency}
                onChange={(e) => setFrequency(e.target.value as EventFrequency)}
              >
                <option value="">Pick one…</option>
                {EVENT_FREQUENCY_OPTIONS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.field}>
              <span>Typical crowd size*</span>
              <select
                className={styles.input}
                value={audience}
                onChange={(e) => setAudience(e.target.value as AudienceSize)}
              >
                <option value="">Pick one…</option>
                {AUDIENCE_SIZE_OPTIONS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className={styles.field}>
            <span>Where do your events happen?</span>
            <input
              className={styles.input}
              value={venueRelationship}
              maxLength={300}
              placeholder="e.g. “I run Café Lune in Bushwick” or “Rotating warehouses + bars”"
              onChange={(e) => setVenueRelationship(e.target.value)}
            />
          </label>

          <div className={styles.field}>
            <span>How do people get tickets / RSVP today?</span>
            <div className={styles.chips}>
              {TICKETING_PLATFORM_OPTIONS.map((p) => {
                const on = platforms.includes(p);
                return (
                  <button
                    key={p}
                    type="button"
                    className={styles.chip}
                    aria-pressed={on}
                    onClick={() => setPlatforms(on ? platforms.filter((x) => x !== p) : [...platforms, p])}
                  >
                    {p}
                  </button>
                );
              })}
            </div>
          </div>
        </>
      ) : null}

      {step === 2 ? (
        <>
          <h2 className={styles.sectionTitle}>Links & verification</h2>
          <p className={styles.sectionIntro}>
            Your socials appear on your page and every event you post. We use them (and your past events) to confirm
            you’re really you.
          </p>

          <p className={styles.subhead}>Your socials — at least one of Instagram, TikTok or website</p>
          <SocialFields socials={profile.socials} onChange={(socials) => patchProfile({ socials })} />

          <p className={styles.subhead}>Past events</p>
          <div className={styles.field}>
            <span>Links to up to 3 past events or flyers</span>
            {pastLinks.map((l, i) => (
              <input
                key={i}
                className={styles.input}
                value={l}
                inputMode="url"
                placeholder={i === 0 ? 'https://ra.co/events/… or an Instagram post' : 'https://…'}
                onChange={(e) => setPastLinks(pastLinks.map((x, j) => (j === i ? e.target.value : x)))}
              />
            ))}
            <p className={styles.hint}>New to hosting? Leave these blank and tell us about your first event below.</p>
          </div>

          <p className={styles.subhead}>Private — only the offmap team sees this</p>
          <div className={styles.row}>
            <label className={styles.field}>
              <span>Contact email*</span>
              <input
                className={styles.input}
                type="email"
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
              />
            </label>
            <label className={styles.field}>
              <span>Phone (optional)</span>
              <input
                className={styles.input}
                type="tel"
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
              />
            </label>
          </div>
          <label className={styles.field}>
            <span>Anything else we should know?</span>
            <textarea
              className={`${styles.input} ${styles.textarea}`}
              value={anythingElse}
              maxLength={1000}
              onChange={(e) => setAnythingElse(e.target.value)}
            />
          </label>

          <label className={styles.checkbox}>
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
            <span>
              I’ll only post real events I’m organizing or hosting, keep details accurate, and cancel listings that
              aren’t happening. Misleading or spammy listings get an account suspended.
            </span>
          </label>
        </>
      ) : null}

      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}

      <div className={styles.actions}>
        {step > 0 || signUp ? (
          <button
            type="button"
            className={styles.linkButton}
            disabled={saving}
            onClick={() => {
              setError(null);
              if (step > 0) setStep(step - 1);
              else signUp?.onBack();
            }}
          >
            ← Back
          </button>
        ) : (
          <span />
        )}
        {step < STEPS.length - 1 ? (
          <button type="button" className={styles.primaryButton} onClick={next} disabled={checking}>
            {checking ? 'Checking…' : 'Continue'}
          </button>
        ) : (
          <button type="submit" className={styles.primaryButton} disabled={saving}>
            {saving
              ? 'Sending…'
              : signUp
                ? 'Create account & apply'
                : resubmitting
                  ? 'Resubmit application'
                  : 'Submit application'}
          </button>
        )}
      </div>
    </form>
  );
}
