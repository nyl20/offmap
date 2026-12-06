'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { ArrowRightIcon, CheckCircleIcon, PaperclipIcon, PushPinIcon } from '@phosphor-icons/react/ssr';
import type { FeedbackKind, FeedbackPostRow, FeedbackVisibility } from '@offmap/db';

import { SegmentedToggle } from '@/components/ui/segmented-toggle';
import { useAuth } from '@/lib/auth-context';
import { submitFeedback } from '@/lib/submit-feedback';
import { KindIcon } from './kind-icon';
import styles from './quick-feedback-card.module.css';

const VISIBILITY_ITEMS = [
  { key: 'public', label: 'Post in the Square' },
  { key: 'dev_only', label: 'Just the dev team' },
];

const COPY: Record<
  FeedbackKind,
  { stamp: string; title: string; blurb: string; titlePh: string; bodyPh: string; submit: string; done: string }
> = {
  feature: {
    stamp: 'Proposal',
    title: 'Propose an Idea',
    blurb: 'Pitch a feature for the townsfolk to second.',
    titlePh: 'e.g. Ambient audio snippets on venue cards',
    bodyPh: 'How would it change the way you find or get around to places?',
    submit: 'Pin it to the Square',
    done: 'Your proposal is pinned!',
  },
  bug: {
    stamp: 'Fault Report',
    title: 'Report a Fault',
    blurb: 'Something broken in town? Tell the caretakers.',
    titlePh: 'e.g. Map pins overlap when zooming out on Safari',
    bodyPh: 'What happened, what you expected, and steps to make it happen again.',
    submit: 'File the report',
    done: 'Report filed — thank you!',
  },
};

type QuickFeedbackCardProps = {
  kind: FeedbackKind;
  onSubmitted?: (post: FeedbackPostRow) => void;
};

// A compact, single-kind version of FeedbackSubmitForm for the profile
// page's Town Square section. Same submission path (submitFeedback); stays
// on the page afterward instead of navigating to the new post.
export function QuickFeedbackCard({ kind, onSubmitted }: QuickFeedbackCardProps) {
  const { user } = useAuth();
  const copy = COPY[kind];
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<FeedbackVisibility>('public');
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [posted, setPosted] = useState<FeedbackPostRow | null>(null);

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
    try {
      const post = await submitFeedback({ kind, title, description, visibility, isAnonymous, authorId: user.id, file });
      setPosted(post);
      setTitle('');
      setDescription('');
      setFile(null);
      onSubmitted?.(post);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit — try again.');
    } finally {
      setLoading(false);
    }
  }

  const tone = kind === 'bug' ? styles.toneBug : styles.toneIdea;

  return (
    <div className={`${styles.notice} ${tone}`}>
      <span className={styles.pin} aria-hidden="true">
        <PushPinIcon size={18} weight="fill" />
      </span>

      <header className={styles.head}>
        <span className={styles.iconRing}>
          <KindIcon kind={kind} size={18} />
        </span>
        <div className={styles.headText}>
          <h3 className={styles.title}>{copy.title}</h3>
          <p className={styles.blurb}>{copy.blurb}</p>
        </div>
        <span className={styles.stamp}>{copy.stamp}</span>
      </header>

      {posted ? (
        <div className={styles.success} role="status">
          <CheckCircleIcon size={36} weight="duotone" />
          <p className={styles.successTitle}>{copy.done}</p>
          <p className={styles.successBody}>
            {posted.visibility === 'public'
              ? 'It’s up on the board for others to second.'
              : 'It went straight to the dev team — only you and they can see it.'}
          </p>
          <div className={styles.successActions}>
            <Link href={`/feedback/${posted.id}`} className={styles.submit}>
              View your notice <ArrowRightIcon size={13} weight="bold" />
            </Link>
            <button type="button" className={styles.ghost} onClick={() => setPosted(null)}>
              Post another
            </button>
          </div>
        </div>
      ) : (
        <form className={styles.form} onSubmit={handleSubmit}>
          <label className={styles.field}>
            <span className={styles.label}>Headline</span>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className={styles.input}
              placeholder={copy.titlePh}
              maxLength={140}
              required
            />
          </label>

          <label className={styles.field}>
            <span className={styles.label}>Particulars</span>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className={`${styles.input} ${styles.textarea}`}
              placeholder={copy.bodyPh}
              required
            />
          </label>

          <div className={styles.row}>
            <SegmentedToggle
              items={VISIBILITY_ITEMS}
              activeKey={visibility}
              onChange={(key) => setVisibility(key as FeedbackVisibility)}
              size="sm"
              aria-label="Public board or dev team only"
            />
            <label className={styles.attach}>
              <PaperclipIcon size={14} weight="bold" />
              <span className={styles.attachName}>{file ? file.name : 'Attach photo'}</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                className={styles.fileInput}
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </label>
          </div>

          <label className={styles.checkbox}>
            <input type="checkbox" checked={isAnonymous} onChange={(e) => setIsAnonymous(e.target.checked)} />
            Sign it anonymously
          </label>

          {error ? <p className={styles.error}>{error}</p> : null}

          <button type="submit" className={styles.submit} disabled={loading}>
            {loading ? 'Pinning…' : copy.submit}
          </button>
        </form>
      )}
    </div>
  );
}
