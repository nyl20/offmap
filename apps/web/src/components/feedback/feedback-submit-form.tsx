'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

import {
  getProfile,
  insertFeedbackPost,
  updateFeedbackPost,
  type FeedbackKind,
  type FeedbackVisibility,
  type ProfileRow,
} from '@offmap/db';

import { useAuth } from '@/lib/auth-context';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { uploadFeedbackPhoto } from '@/lib/upload-photo';
import { SegmentedToggle } from '@/components/ui/segmented-toggle';
import { KindIcon } from './kind-icon';
import styles from './feedback-submit-form.module.css';

const KIND_ITEMS = [
  { key: 'feature', label: 'Feature idea', icon: <KindIcon kind="feature" size={16} /> },
  { key: 'bug', label: 'Bug report', icon: <KindIcon kind="bug" size={16} /> },
];

const VISIBILITY_ITEMS = [
  { key: 'public', label: 'Public board' },
  { key: 'dev_only', label: 'Just the dev team' },
];

export function FeedbackSubmitForm() {
  const router = useRouter();
  const { user } = useAuth();
  const [profile, setProfile] = useState<ProfileRow | null>(null);

  const [kind, setKind] = useState<FeedbackKind>('feature');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<FeedbackVisibility>('public');
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [file, setFile] = useState<File | null>(null);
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

    if (!title.trim() || !description.trim()) {
      setError('Please add a title and a description.');
      return;
    }
    if (!user) {
      setError('Please sign in to submit.');
      return;
    }

    setLoading(true);
    const supabase = getBrowserSupabase();
    let post;
    try {
      post = await insertFeedbackPost(supabase, {
        kind,
        title: title.trim(),
        description: description.trim(),
        authorId: user.id,
        isAnonymous,
        visibility,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit — try again.');
      setLoading(false);
      return;
    }

    // The post itself is already saved at this point — a failed image
    // attach (a rejected photo, a flaky upload) shouldn't strand the user
    // on this form looking like nothing happened, or invite a duplicate
    // resubmit. Surface it after landing on the post instead of here.
    if (file) {
      try {
        const imagePath = await uploadFeedbackPhoto(supabase, file, post.id, user.id);
        await updateFeedbackPost(supabase, post.id, { imagePath });
      } catch (err) {
        console.error('failed to attach feedback image', err);
      }
    }

    router.push(`/feedback/${post.id}`);
  }

  return (
    <form className={styles.card} onSubmit={handleSubmit}>
      <div className={styles.field}>
        <span>What is this?</span>
        <SegmentedToggle items={KIND_ITEMS} activeKey={kind} onChange={(key) => setKind(key as FeedbackKind)} aria-label="Feature or bug" />
      </div>

      <label className={styles.field}>
        <span>Title*</span>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className={styles.input}
          placeholder={kind === 'bug' ? 'The map crashes when…' : 'Add a dark mode toggle'}
          required
        />
      </label>

      <label className={styles.field}>
        <span>Description*</span>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className={`${styles.input} ${styles.textarea}`}
          placeholder="What should we know? Steps to reproduce, why it'd help, etc."
          required
        />
      </label>

      <label className={styles.photoInputLabel}>
        {file ? file.name : 'Attach a photo (optional)'}
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
          className={styles.photoInput}
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
      </label>

      <div className={styles.field}>
        <span>Who sees this?</span>
        <SegmentedToggle
          items={VISIBILITY_ITEMS}
          activeKey={visibility}
          onChange={(key) => setVisibility(key as FeedbackVisibility)}
          aria-label="Public board or dev team only"
        />
      </div>

      <label className={styles.checkboxField}>
        <input type="checkbox" checked={isAnonymous} onChange={(e) => setIsAnonymous(e.target.checked)} />
        <span>
          Post anonymously —{' '}
          {isAnonymous ? 'shown as "Anonymous".' : `otherwise, shown as "${profile?.username ?? 'you'}".`}
        </span>
      </label>

      {error ? <p className={styles.error}>{error}</p> : null}

      <div className={styles.actions}>
        <button type="submit" className={styles.submitButton} disabled={loading}>
          {loading ? 'Sharing…' : 'Share feedback'}
        </button>
      </div>
    </form>
  );
}
