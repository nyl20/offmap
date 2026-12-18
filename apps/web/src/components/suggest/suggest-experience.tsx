'use client';

import { useEffect, useState, type FormEvent } from 'react';

import { getProfile, insertCommunitySubmission, updateCommunitySubmission, type ProfileRow } from '@offmap/db';
import { CATEGORIES } from '@offmap/shared';

import { useAuth } from '@/lib/auth-context';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { uploadSubmissionPhoto } from '@/lib/upload-photo';
import { SegmentedToggle } from '@/components/ui/segmented-toggle';

import styles from './suggest-experience.module.css';

type Kind = 'event' | 'place';
type Stage = 'form' | 'submitted';

const KIND_ITEMS = [
  { key: 'event', label: 'Event' },
  { key: 'place', label: 'Place' },
];

const MAX_CATEGORY_HINTS = 2;

const PRICE_OPTIONS = ['< $10', '$10-$20', '$20-$30', '$30-$40', '$40-$50', '$50+', 'Donation encouraged', 'Custom'];

export function SuggestExperience() {
  const { user } = useAuth();
  const [profile, setProfile] = useState<ProfileRow | null>(null);

  const [stage, setStage] = useState<Stage>('form');
  const [kind, setKind] = useState<Kind>('event');
  const [name, setName] = useState('');
  const [link, setLink] = useState('');
  const [address, setAddress] = useState('');
  const [dateTime, setDateTime] = useState('');
  const [priceOption, setPriceOption] = useState('');
  const [customPrice, setCustomPrice] = useState('');
  const [description, setDescription] = useState('');
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [categoryHints, setCategoryHints] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!user) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setProfile(null);
      return;
    }
    getProfile(getBrowserSupabase(), user.id).then(setProfile).catch(() => setProfile(null));
  }, [user]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (!name.trim() || !link.trim() || !address.trim()) {
      setError('Please fill out all required fields.');
      return;
    }
    if (kind === 'event' && !dateTime) {
      setError('Please choose a date and time for this event.');
      return;
    }
    if (!user) {
      setError('Please sign in to submit.');
      return;
    }

    const priceText = kind === 'event' ? (priceOption === 'Custom' ? customPrice.trim() || null : priceOption || null) : null;

    setLoading(true);
    const supabase = getBrowserSupabase();
    let submission;
    try {
      submission = await insertCommunitySubmission(supabase, {
        kind,
        name: name.trim(),
        link: link.trim(),
        address: address.trim(),
        startTime: kind === 'event' ? new Date(dateTime).toISOString() : null,
        priceText,
        description: description.trim() || null,
        submittedByUserId: user.id,
        categoryHints,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit — try again.');
      setLoading(false);
      return;
    }

    // The submission itself is already saved at this point — a failed
    // image attach (a rejected photo, a flaky upload) shouldn't strand the
    // user looking like nothing happened, or invite a duplicate resubmit.
    // Same ordering as feedback-submit-form.tsx.
    if (photoFile) {
      try {
        const imageStoragePath = await uploadSubmissionPhoto(supabase, photoFile, submission.id, user.id);
        await updateCommunitySubmission(supabase, submission.id, { imageStoragePath });
      } catch (err) {
        console.error('failed to attach submission image', err);
      }
    }

    setLoading(false);
    setStage('submitted');
  }

  function reset() {
    setStage('form');
    setName('');
    setLink('');
    setAddress('');
    setDateTime('');
    setPriceOption('');
    setCustomPrice('');
    setDescription('');
    setPhotoFile(null);
    setCategoryHints([]);
    setError(null);
  }

  function toggleHint(id: string) {
    setCategoryHints((prev) =>
      prev.includes(id) ? prev.filter((c) => c !== id) : prev.length >= MAX_CATEGORY_HINTS ? prev : [...prev, id]
    );
  }

  if (stage === 'submitted') {
    return (
      <div className={styles.card}>
        <p className={styles.submittedTitle}>Submitted for review</p>
        <p className={styles.submittedBody}>
          Thanks — we’ll double-check the details and fill in the rest before it shows up on the map. Keep an eye out:
          there’s a little surprise waiting for you when it’s approved.
        </p>
        <button type="button" className={styles.linkButton} onClick={reset}>
          Add another
        </button>
      </div>
    );
  }

  return (
    <form className={styles.card} onSubmit={handleSubmit}>
      <SegmentedToggle items={KIND_ITEMS} activeKey={kind} onChange={(key) => setKind(key as Kind)} aria-label="Event or place" />

      <label className={styles.field}>
        <span>{kind === 'event' ? 'Event name*' : 'Place name*'}</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={styles.input}
          placeholder={kind === 'event' ? 'Jazz night behind the bookstore' : 'The corner bookstore'}
          required
        />
      </label>

      <label className={styles.field}>
        <span>Official website or post*</span>
        <input
          value={link}
          onChange={(e) => setLink(e.target.value)}
          className={styles.input}
          placeholder="https://..."
          inputMode="url"
          required
        />
      </label>

      <label className={styles.field}>
        <span>Address*</span>
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          className={styles.input}
          placeholder="Street address or cross streets"
          required
        />
      </label>

      {kind === 'event' ? (
        <label className={styles.field}>
          <span>Date & time*</span>
          <input
            type="datetime-local"
            value={dateTime}
            onChange={(e) => setDateTime(e.target.value)}
            className={styles.input}
            required
          />
        </label>
      ) : null}

      {kind === 'event' ? (
        <label className={styles.field}>
          <span>Price</span>
          <select value={priceOption} onChange={(e) => setPriceOption(e.target.value)} className={styles.input}>
            <option value="">Pick one…</option>
            {PRICE_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {kind === 'event' && priceOption === 'Custom' ? (
        <label className={styles.field}>
          <span>Custom price</span>
          <input
            value={customPrice}
            onChange={(e) => setCustomPrice(e.target.value)}
            className={styles.input}
            placeholder="e.g. $15 suggested"
          />
        </label>
      ) : null}

      <label className={styles.field}>
        <span>Notes</span>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className={`${styles.input} ${styles.textarea}`}
          placeholder="What should people know before they go?"
        />
      </label>

      <div className={styles.field}>
        <span>What kind of {kind === 'event' ? 'event' : 'place'} is it? (pick up to {MAX_CATEGORY_HINTS})</span>
        <div className={styles.chips}>
          {CATEGORIES.map((c) => {
            const on = categoryHints.includes(c.id);
            return (
              <button
                key={c.id}
                type="button"
                className={`${styles.chip} ${on ? styles.chipOn : ''}`}
                aria-pressed={on}
                disabled={!on && categoryHints.length >= MAX_CATEGORY_HINTS}
                onClick={() => toggleHint(c.id)}
              >
                {c.shortLabel}
              </button>
            );
          })}
        </div>
      </div>

      <label className={styles.photoInputLabel}>
        {photoFile ? photoFile.name : `Add a photo of the ${kind === 'event' ? 'event' : 'place'} (optional)`}
        {!photoFile ? <span className={styles.photoHint}>Suggestions with a photo get approved faster</span> : null}
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
          className={styles.photoInput}
          onChange={(e) => setPhotoFile(e.target.files?.[0] ?? null)}
        />
      </label>

      <div className={styles.field}>
        <span>Who can we thank? ♥</span>
        <p className={styles.readonlyValue}>{profile?.username ?? user?.email ?? 'Signed in'}</p>
      </div>

      {error ? <p className={styles.error}>{error}</p> : null}

      <div className={styles.actions}>
        <button type="submit" className={styles.submitButton} disabled={loading}>
          {loading ? 'Sharing…' : 'Share suggestion'}
        </button>
      </div>
    </form>
  );
}
