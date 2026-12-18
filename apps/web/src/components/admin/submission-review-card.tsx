'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CheckCircleIcon, WarningCircleIcon, XCircleIcon } from '@phosphor-icons/react/ssr';
import type { SubmissionForReviewRow, SubmissionImageCandidate, SubmissionVerdict } from '@offmap/db';
import { CATEGORIES } from '@offmap/shared';

import { SharedBySticker } from '@/components/detail/shared-by-sticker';
import { publicPhotoUrl } from '@/lib/photo-url';
import styles from './submission-review-card.module.css';

const WHEN = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const VERDICT: Record<SubmissionVerdict, { label: string; tone: string }> = {
  verified: { label: 'Verified', tone: styles.verdictGood },
  likely: { label: 'Looks right', tone: styles.verdictGood },
  needs_look: { label: 'Needs a look', tone: styles.verdictWarn },
  suggest_reject: { label: 'Suggest reject', tone: styles.verdictBad },
};

const SOURCE_LABEL: Record<SubmissionImageCandidate['source'], string> = {
  submitter_photo: 'Their photo',
  website: 'From their site',
  logo: 'Logo',
};

type Fields = {
  name: string;
  description: string;
  address: string;
  venueName: string;
  phone: string;
  websiteUrl: string;
  openingHours: string;
  categories: string[];
  isHostOnly: boolean;
  imageIndex: number; // -1 = no image
};

export function SubmissionReviewCard({ submission: s }: { submission: SubmissionForReviewRow }) {
  const router = useRouter();
  const review = s.review_data;
  const p = review?.proposed ?? null;

  // The submitter's photo is offered even before checks run.
  const images = useMemo<SubmissionImageCandidate[]>(() => {
    const list = [...(p?.images ?? [])];
    if (s.image_storage_path && !list.some((i) => i.source === 'submitter_photo')) {
      const url = publicPhotoUrl(s.image_storage_path);
      if (url) list.unshift({ source: 'submitter_photo', url, storagePath: s.image_storage_path });
    }
    return list;
  }, [p, s.image_storage_path]);

  const [f, setF] = useState<Fields>(() => ({
    name: p?.name ?? s.name,
    description: p?.description ?? s.description ?? '',
    address: p?.address ?? s.address,
    venueName: p?.venueName ?? '',
    phone: p?.phone ?? '',
    websiteUrl: p?.websiteUrl ?? '',
    openingHours: p?.openingHours ?? '',
    categories: p?.categories?.length ? p.categories : (s.category_hints ?? []),
    isHostOnly: p?.isHostOnly ?? false,
    imageIndex: images.length ? 0 : -1,
  }));
  const [note, setNote] = useState(s.review_note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const set = <K extends keyof Fields>(k: K, v: Fields[K]) => setF((prev) => ({ ...prev, [k]: v }));
  const toggleCategory = (id: string) =>
    set('categories', f.categories.includes(id) ? f.categories.filter((c) => c !== id) : [...f.categories, id].slice(0, 3));

  const chosenImage = f.imageIndex >= 0 ? images[f.imageIndex] ?? null : null;
  const addressEdited = f.address.trim() !== (p?.address ?? s.address);
  const isPending = s.status === 'pending';

  async function send(body: unknown, doneLabel: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/submissions/${s.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setDone(doneLabel);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setBusy(false);
    }
  }

  function approve() {
    if (!f.categories.length) {
      setError('Pick at least one category — without one it never shows on the map.');
      return;
    }
    // An edited address is re-geocoded server-side, so drop the checked coords.
    const keepGeo = !addressEdited && p;
    send(
      {
        action: 'approve',
        note: note.trim() || null,
        fields: {
          name: f.name,
          description: f.description || null,
          address: f.address,
          addressLine: keepGeo ? p.addressLine : null,
          city: keepGeo ? p.city : null,
          region: keepGeo ? p.region : null,
          postalCode: keepGeo ? p.postalCode : null,
          lat: keepGeo ? p.lat : null,
          lng: keepGeo ? p.lng : null,
          neighborhood: keepGeo ? p.neighborhood : null,
          market: p?.market ?? 'nyc',
          websiteUrl: f.websiteUrl || null,
          phone: f.phone || null,
          openingHours: f.openingHours || null,
          categories: f.categories,
          subCategories: p?.subCategories ?? [],
          isHostOnly: f.isHostOnly,
          image: chosenImage,
          venueName: f.venueName || null,
          venueId: keepGeo ? p.venueId : null,
        },
      },
      'Approved — it’s on the map, and the submitter gets confetti next visit.'
    );
  }

  function reject() {
    if (!note.trim()) {
      setError('Add a note saying why.');
      return;
    }
    send({ action: 'reject', note: note.trim() }, 'Rejected.');
  }

  const listingHref = s.venue_id ? `/venue/${s.venue_id}` : s.event_id ? `/event/${s.event_id}` : null;

  return (
    <article className={styles.card}>
      <header className={styles.head}>
        <div>
          <p className={styles.kicker}>
            {s.kind === 'place' ? 'Place' : 'Event'} · #{s.id} · from @{s.submitter_username ?? 'unknown'} ·{' '}
            {WHEN.format(new Date(s.created_at))}
          </p>
          <h2 className={styles.name}>{s.name}</h2>
          <a href={s.link} target="_blank" rel="noopener noreferrer" className={styles.link}>
            {s.link}
          </a>
        </div>
        {review ? (
          <span className={`${styles.verdict} ${VERDICT[review.verdict].tone}`}>{VERDICT[review.verdict].label}</span>
        ) : (
          <span className={`${styles.verdict} ${styles.verdictWarn}`}>Checks pending</span>
        )}
      </header>

      <div className={styles.columns}>
        {/* Preview: roughly what the listing's hero will look like. */}
        <section className={styles.preview} aria-label="Preview">
          <div className={styles.hero}>
            {chosenImage ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={chosenImage.url} alt="" />
            ) : (
              <div className={styles.heroEmpty}>No image</div>
            )}
            {s.submitter_username ? <SharedBySticker username={s.submitter_username} className={styles.sticker} /> : null}
          </div>
          {images.length ? (
            <div className={styles.thumbs} role="radiogroup" aria-label="Image">
              {images.map((img, i) => (
                <button
                  key={img.url}
                  type="button"
                  role="radio"
                  aria-checked={f.imageIndex === i}
                  className={`${styles.thumb} ${f.imageIndex === i ? styles.thumbOn : ''}`}
                  onClick={() => set('imageIndex', i)}
                  title={SOURCE_LABEL[img.source]}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={img.url} alt={SOURCE_LABEL[img.source]} />
                </button>
              ))}
              <button
                type="button"
                role="radio"
                aria-checked={f.imageIndex === -1}
                className={`${styles.thumb} ${styles.thumbNone} ${f.imageIndex === -1 ? styles.thumbOn : ''}`}
                onClick={() => set('imageIndex', -1)}
              >
                None
              </button>
            </div>
          ) : (
            <p className={styles.hint}>No photo yet — they can add one from their profile while it’s pending.</p>
          )}
          {s.description ? (
            <blockquote className={styles.quote}>
              “{s.description}”<span> — @{s.submitter_username ?? 'submitter'}</span>
            </blockquote>
          ) : null}
          {s.kind === 'event' ? (
            <p className={styles.hint}>
              {s.start_time ? new Date(s.start_time).toLocaleString() : 'No time'} · {s.price_text ?? 'no price given'}
            </p>
          ) : null}
        </section>

        <section className={styles.checks} aria-label="Checks">
          {review ? (
            <ul className={styles.checkList}>
              {review.checks.map((c) => (
                <li key={c.id} className={styles.check}>
                  {c.status === 'pass' ? (
                    <CheckCircleIcon weight="fill" className={styles.pass} size={18} />
                  ) : c.status === 'warn' ? (
                    <WarningCircleIcon weight="fill" className={styles.warn} size={18} />
                  ) : (
                    <XCircleIcon weight="fill" className={styles.fail} size={18} />
                  )}
                  <div>
                    <strong>{c.label}</strong>
                    <span>{c.detail}</span>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.hint}>
              Checks haven’t run yet. Run <code>npm run check-submissions</code> in data/ingestion (or wait for the next
              scrape), or fill the fields in by hand.
            </p>
          )}
          {review?.duplicates.length ? (
            <div className={styles.dupes}>
              <strong>Possibly already on the map</strong>
              {review.duplicates.map((d) => (
                <div key={d.venueId} className={styles.dupe}>
                  <Link href={`/venue/${d.venueId}`} target="_blank">
                    {d.name}
                  </Link>{' '}
                  <span>
                    #{d.venueId} · {d.reason}
                    {d.canDisplay ? '' : ' · hidden'}
                  </span>
                  {isPending ? (
                    <span className={styles.dupeActions}>
                      <button
                        type="button"
                        className={styles.secondary}
                        disabled={busy}
                        onClick={() => send({ action: 'link', venueId: d.venueId, note: note.trim() || null }, 'Marked as already on the map.')}
                      >
                        Already on map
                      </button>
                      {!d.canDisplay ? (
                        <button
                          type="button"
                          className={styles.secondary}
                          disabled={busy}
                          onClick={() =>
                            send({ action: 'link', venueId: d.venueId, credit: true, note: note.trim() || null }, 'Linked and credited.')
                          }
                        >
                          Fill it in + credit
                        </button>
                      ) : null}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </section>
      </div>

      {isPending ? (
        <>
          <div className={styles.form}>
            <label>
              <span>Name</span>
              <input value={f.name} onChange={(e) => set('name', e.target.value)} />
            </label>
            {s.kind === 'event' ? (
              <label>
                <span>Venue name {p?.venueId ? `(existing #${p.venueId})` : ''}</span>
                <input value={f.venueName} onChange={(e) => set('venueName', e.target.value)} />
              </label>
            ) : null}
            <label className={styles.wide}>
              <span>Address {addressEdited ? '(edited — will re-geocode)' : p?.neighborhood ? `· ${p.neighborhood}` : ''}</span>
              <input value={f.address} onChange={(e) => set('address', e.target.value)} />
            </label>
            <label className={styles.wide}>
              <span>Description {p?.sources.description ? `· from ${p.sources.description}` : ''}</span>
              <textarea rows={3} value={f.description} onChange={(e) => set('description', e.target.value)} />
            </label>
            {s.kind === 'place' ? (
              <>
                <label>
                  <span>Website</span>
                  <input value={f.websiteUrl} onChange={(e) => set('websiteUrl', e.target.value)} />
                </label>
                <label>
                  <span>Phone {p?.sources.phone && p.sources.phone !== 'none' ? `· ${p.sources.phone}` : ''}</span>
                  <input value={f.phone} onChange={(e) => set('phone', e.target.value)} />
                </label>
                <label className={styles.wide}>
                  <span>Hours (OSM format) {p?.sources.openingHours && p.sources.openingHours !== 'none' ? `· ${p.sources.openingHours}` : ''}</span>
                  <input value={f.openingHours} onChange={(e) => set('openingHours', e.target.value)} />
                </label>
              </>
            ) : null}
            <div className={styles.wide}>
              <span className={styles.fieldLabel}>
                Categories (up to 3){s.category_hints?.length ? ` · they picked ${s.category_hints.join(', ')}` : ''}
              </span>
              <div className={styles.chips}>
                {CATEGORIES.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`${styles.chip} ${f.categories.includes(c.id) ? styles.chipOn : ''}`}
                    aria-pressed={f.categories.includes(c.id)}
                    onClick={() => toggleCategory(c.id)}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>
            {s.kind === 'place' ? (
              <label className={styles.checkbox}>
                <input type="checkbox" checked={f.isHostOnly} onChange={(e) => set('isHostOnly', e.target.checked)} />
                <span>Host location only (a café or bar that hosts things, not a destination itself)</span>
              </label>
            ) : null}
            {p?.eventSourceUrl ? (
              <p className={styles.hint}>
                After approval, <a href={p.eventSourceUrl}>{p.eventSourceUrl}</a> is queued as a candidate event source
                {p.eventSourceRender ? ' (needs a headless render)' : ''}.
              </p>
            ) : null}
          </div>

          <label className={styles.noteField}>
            <span>Note (required to reject; the submitter doesn’t see it)</span>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
          </label>
        </>
      ) : (
        <p className={styles.hint}>
          {s.status === 'promoted' ? 'Approved' : s.status === 'duplicate' ? 'Already on the map' : 'Rejected'}
          {s.reviewed_at ? ` ${WHEN.format(new Date(s.reviewed_at))}` : ''}
          {s.review_note ? ` — ${s.review_note}` : ''}
          {listingHref ? (
            <>
              {' · '}
              <Link href={listingHref}>View listing</Link>
            </>
          ) : null}
          {s.status === 'promoted' ? (s.celebrated_at ? ' · confetti seen' : ' · confetti waiting') : ''}
        </p>
      )}

      {error ? <p className={styles.error}>{error}</p> : null}
      {done ? <p className={styles.done}>{done}</p> : null}

      {isPending && !done ? (
        <div className={styles.actions}>
          <button type="button" className={styles.approve} disabled={busy} onClick={approve}>
            {busy ? 'Working…' : 'Approve & put on map'}
          </button>
          <button type="button" className={styles.danger} disabled={busy} onClick={reject}>
            Reject
          </button>
        </div>
      ) : null}
    </article>
  );
}
