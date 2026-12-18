'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { CameraPlusIcon, MapPinPlusIcon } from '@phosphor-icons/react/ssr';
import { getMySubmissions, updateCommunitySubmission, type MySubmissionRow } from '@offmap/db';
import { resolveDisplayImageUrl } from '@offmap/shared';

import { useAuth } from '@/lib/auth-context';
import { mapMakerStatus } from '@/lib/map-maker';
import { publicPhotoUrl } from '@/lib/photo-url';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { uploadSubmissionPhoto } from '@/lib/upload-photo';
import styles from './my-submissions-section.module.css';

const STATUS: Record<MySubmissionRow['status'], { label: string; tone: string }> = {
  pending: { label: 'In review', tone: styles.pending },
  promoted: { label: 'On the map', tone: styles.promoted },
  duplicate: { label: 'Already on the map', tone: styles.duplicate },
  discarded: { label: 'Not added', tone: styles.discarded },
};

function thumbFor(s: MySubmissionRow): string | null {
  const listing = s.venues ?? s.events;
  return resolveDisplayImageUrl(listing, process.env.NEXT_PUBLIC_SUPABASE_URL ?? '') ?? publicPhotoUrl(s.image_storage_path);
}

// The member's /suggest submissions: what's in review, what made it onto the
// map (with a link), and a nudge to add a photo while one is still in review —
// listings with a photo look better and get approved faster.
export function MySubmissionsSection() {
  const { user } = useAuth();
  const [rows, setRows] = useState<MySubmissionRow[] | null>(null);
  const [uploadingId, setUploadingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const targetRef = useRef<number | null>(null);
  const userId = user?.id ?? null;

  const load = useCallback(async () => {
    if (!userId) return;
    try {
      setRows(await getMySubmissions(getBrowserSupabase(), userId));
    } catch {
      setRows([]);
    }
  }, [userId]);

  useEffect(() => {
    // setRows only runs after the fetch resolves, not synchronously.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  function pickPhoto(id: number) {
    targetRef.current = id;
    setError(null);
    fileRef.current?.click();
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    const id = targetRef.current;
    if (!file || !id || !userId) return;
    setUploadingId(id);
    try {
      const supabase = getBrowserSupabase();
      const path = await uploadSubmissionPhoto(supabase, file, id, userId);
      await updateCommunitySubmission(supabase, id, { imageStoragePath: path });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploadingId(null);
    }
  }

  if (!rows?.length) return null;
  const approved = rows.filter((r) => r.status === 'promoted').length;
  const maker = mapMakerStatus(approved);

  return (
    <section className={styles.section} id="my-suggestions" aria-labelledby="my-suggestions-title">
      <div className={styles.head}>
        <div>
          <span className={styles.eyebrow}>Places you put on the map</span>
          <h2 className={styles.title} id="my-suggestions-title">
            Your suggestions
          </h2>
        </div>
        <div className={styles.headRight}>
          {maker.tier ? <span className={styles.stamp}>{maker.tier.name}</span> : null}
          {maker.next ? (
            <span className={styles.progress}>
              {approved} of {maker.next.at} to {maker.next.name}
            </span>
          ) : null}
          <Link href="/suggest" className={styles.suggest}>
            <MapPinPlusIcon size={14} weight="bold" /> Suggest another
          </Link>
        </div>
      </div>

      <ul className={styles.list}>
        {rows.map((s) => {
          const thumb = thumbFor(s);
          const href = s.status !== 'discarded' && s.venue_id ? `/venue/${s.venue_id}` : s.event_id ? `/event/${s.event_id}` : null;
          const needsPhoto = s.status === 'pending' && !s.image_storage_path;
          const body = (
            <>
              <span className={styles.thumb}>
                {thumb ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={thumb} alt="" />
                ) : (
                  <MapPinPlusIcon size={22} weight="duotone" />
                )}
              </span>
              <span className={styles.text}>
                <span className={styles.name}>{s.venues?.name ?? s.events?.title ?? s.name}</span>
                <span className={`${styles.status} ${STATUS[s.status].tone}`}>{STATUS[s.status].label}</span>
              </span>
            </>
          );
          return (
            <li key={s.id} className={styles.item}>
              {href ? (
                <Link href={href} className={styles.row}>
                  {body}
                </Link>
              ) : (
                <div className={styles.row}>{body}</div>
              )}
              {needsPhoto ? (
                <button type="button" className={styles.addPhoto} onClick={() => pickPhoto(s.id)} disabled={uploadingId === s.id}>
                  <CameraPlusIcon size={14} weight="bold" />
                  {uploadingId === s.id ? 'Uploading…' : 'Add a photo'}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {error ? <p className={styles.error}>{error}</p> : null}
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={onFile} />
    </section>
  );
}
