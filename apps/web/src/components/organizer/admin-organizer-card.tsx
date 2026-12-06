'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { reviewOrganizer, type OrganizerStatus, type PendingOrganizerRow } from '@offmap/db';
import {
  AUDIENCE_SIZE_OPTIONS,
  EVENT_FREQUENCY_OPTIONS,
  organizerSocialLinks,
  organizerTypeLabel,
} from '@offmap/shared';

import { getBrowserSupabase } from '@/lib/supabase/client';
import { publicPhotoUrl } from '@/lib/photo-url';
import { SocialLinks } from './social-links';
import styles from './admin-organizer-card.module.css';

const SUBMITTED = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function AdminOrganizerCard({ organizer: o }: { organizer: PendingOrganizerRow }) {
  const router = useRouter();
  const app = o.organizer_applications;
  const [note, setNote] = useState(app?.review_note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const avatar = publicPhotoUrl(o.avatar_path);

  async function act(status: OrganizerStatus, verified?: boolean) {
    if ((status === 'rejected' || status === 'suspended') && !note.trim()) {
      setError('Add a note — the organizer sees it.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await reviewOrganizer(getBrowserSupabase(), { organizerId: o.id, status, note: note.trim() || null, verified });
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setBusy(false);
    }
  }

  const rows: [string, React.ReactNode][] = [
    ['Type', organizerTypeLabel(o.organizer_type)],
    ['Categories', o.categories.join(', ') || '—'],
    ['Frequency', EVENT_FREQUENCY_OPTIONS.find((x) => x.id === app?.event_frequency)?.label ?? '—'],
    ['Crowd size', AUDIENCE_SIZE_OPTIONS.find((x) => x.id === app?.typical_audience_size)?.label ?? '—'],
    ['Where', app?.venue_relationship ?? '—'],
    ['Ticketing', app?.ticketing_platforms.join(', ') || '—'],
    [
      'Past events',
      app?.past_event_links.length ? (
        <ul className={styles.links}>
          {app.past_event_links.map((l) => (
            <li key={l}>
              <a href={l} target="_blank" rel="noopener noreferrer">
                {l}
              </a>
            </li>
          ))}
        </ul>
      ) : (
        '—'
      ),
    ],
    ['Contact', [app?.contact_email, app?.contact_phone].filter(Boolean).join(' · ') || '—'],
    ['Notes', app?.anything_else ?? '—'],
  ];

  return (
    <article className={styles.card}>
      <header className={styles.head}>
        {avatar ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={avatar} alt="" className={styles.avatar} />
        ) : (
          <span className={styles.avatar} aria-hidden="true" />
        )}
        <div>
          <h2 className={styles.name}>
            {o.display_name} {o.verified ? <span className={styles.badge}>Verified</span> : null}
          </h2>
          <p className={styles.meta}>
            @{o.profiles?.username ?? '—'} · <Link href={`/organizer/${o.slug}`}>/organizer/{o.slug}</Link> · submitted{' '}
            {SUBMITTED.format(new Date(o.submitted_at))}
          </p>
        </div>
      </header>
      {o.bio ? <p className={styles.bio}>{o.bio}</p> : null}
      <SocialLinks links={organizerSocialLinks(o)} />
      <dl className={styles.grid}>
        {rows.map(([k, v]) => (
          <div key={k} className={styles.row}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>

      <label className={styles.noteField}>
        <span>Note to organizer (required to reject/suspend)</span>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
      </label>
      {error ? <p className={styles.error}>{error}</p> : null}

      <div className={styles.actions}>
        {o.status !== 'approved' ? (
          <>
            <button type="button" className={styles.approve} disabled={busy} onClick={() => act('approved')}>
              Approve
            </button>
            <button type="button" className={styles.approve} disabled={busy} onClick={() => act('approved', true)}>
              Approve + verify
            </button>
          </>
        ) : (
          <button type="button" className={styles.secondary} disabled={busy} onClick={() => act('approved', !o.verified)}>
            {o.verified ? 'Remove verified badge' : 'Give verified badge'}
          </button>
        )}
        {o.status === 'pending' ? (
          <button type="button" className={styles.danger} disabled={busy} onClick={() => act('rejected')}>
            Reject
          </button>
        ) : null}
        {o.status === 'approved' ? (
          <button type="button" className={styles.danger} disabled={busy} onClick={() => act('suspended')}>
            Suspend
          </button>
        ) : null}
      </div>
    </article>
  );
}
