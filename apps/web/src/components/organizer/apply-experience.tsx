'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  upsertOrganizer,
  upsertOrganizerApplication,
  type AudienceSize,
  type EventFrequency,
  type OrganizerApplicationRow,
  type OrganizerRow,
} from '@offmap/db';
import {
  AUDIENCE_SIZE_OPTIONS,
  EVENT_FREQUENCY_OPTIONS,
  TICKETING_PLATFORM_OPTIONS,
  normalizeSocialUrl,
} from '@offmap/shared';

import { getBrowserSupabase } from '@/lib/supabase/client';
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

type ApplyExperienceProps = {
  userId: string;
  email: string | null;
  organizer: OrganizerRow | null;
  application: OrganizerApplicationRow | null;
};

const STEPS = ['About you', 'What you’ll post', 'Links & verification'];

// Three-step organizer application. Questions follow what approval-gated
// event platforms ask promoters: who you are, what/how often/how big you
// run, where you're already visible (socials), and proof you've done it
// before (past event links) — plus private contact details so a reviewer
// can verify by DM or email. Contact details never appear publicly
// (organizer_applications is owner + admin only).
export function ApplyExperience({ userId, email, organizer, application }: ApplyExperienceProps) {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [profile, setProfile] = useState<ProfileDraft>(() => profileDraftFrom(organizer));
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
    if (pastLinks.some((l) => l.trim() && !normalizeSocialUrl(l))) return 'One of your past-event links isn’t a valid web address.';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contactEmail.trim())) return 'Add an email we can reach you at.';
    if (!agreed) return 'Please agree to the organizer guidelines.';
    return null;
  }

  function next() {
    const problem = validateStep(step);
    setError(problem);
    if (!problem) setStep((s) => s + 1);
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
    const supabase = getBrowserSupabase();
    try {
      await upsertOrganizer(supabase, userId, {
        display_name: profile.displayName.trim(),
        slug: profile.slug,
        organizer_type: profile.organizerType || 'other',
        bio: profile.bio.trim() || null,
        categories: profile.categories,
        avatar_path: profile.avatarPath,
        ...socialColumns(profile.socials),
        // An owner may only move rejected → pending; the DB trigger
        // enforces that and ignores status on first insert.
        ...(resubmitting ? { status: 'pending' as const } : {}),
      });
      await upsertOrganizerApplication(supabase, userId, {
        contact_email: contactEmail.trim(),
        contact_phone: contactPhone.trim() || null,
        event_frequency: frequency || null,
        typical_audience_size: audience || null,
        ticketing_platforms: platforms,
        past_event_links: pastLinks.map((l) => normalizeSocialUrl(l)).filter((l): l is string => Boolean(l)),
        venue_relationship: venueRelationship.trim() || null,
        anything_else: anythingElse.trim() || null,
        agreed_guidelines_at: application?.agreed_guidelines_at ?? new Date().toISOString(),
      });
      setDone(true);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit — try again.');
    } finally {
      setSaving(false);
    }
  }

  if (done) {
    return (
      <div className={styles.card}>
        <p className={styles.doneTitle}>Application sent 🎉</p>
        <p className={styles.doneBody}>
          Thanks, {profile.displayName.trim()}. We review every organizer by hand — usually within two days — and may reach
          out on Instagram or by email to confirm it’s you. You’ll see your organizer dashboard on your account page as
          soon as you’re approved.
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

  return (
    <form className={styles.card} onSubmit={submit} noValidate>
      <ol className={styles.steps}>
        {STEPS.map((label, i) => (
          <li key={label} className={i === step ? styles.stepActive : i < step ? styles.stepDone : undefined}>
            <span className={styles.stepNum}>{i + 1}</span>
            {label}
          </li>
        ))}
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
              <select className={styles.input} value={frequency} onChange={(e) => setFrequency(e.target.value as EventFrequency)}>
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
              <select className={styles.input} value={audience} onChange={(e) => setAudience(e.target.value as AudienceSize)}>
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
              <input className={styles.input} type="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} />
            </label>
            <label className={styles.field}>
              <span>Phone (optional)</span>
              <input className={styles.input} type="tel" value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} />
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

      {error ? <p className={styles.error} role="alert">{error}</p> : null}

      <div className={styles.actions}>
        {step > 0 ? (
          <button type="button" className={styles.linkButton} onClick={() => { setError(null); setStep(step - 1); }}>
            ← Back
          </button>
        ) : (
          <span />
        )}
        {step < STEPS.length - 1 ? (
          <button type="button" className={styles.primaryButton} onClick={next}>
            Continue
          </button>
        ) : (
          <button type="submit" className={styles.primaryButton} disabled={saving}>
            {saving ? 'Sending…' : resubmitting ? 'Resubmit application' : 'Submit application'}
          </button>
        )}
      </div>
    </form>
  );
}
