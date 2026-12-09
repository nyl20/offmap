'use client';

import { useState } from 'react';
import type { OrganizerRow, OrganizerType } from '@offmap/db';
import {
  CATEGORIES,
  ORGANIZER_SLUG_PATTERN,
  ORGANIZER_TYPES,
  RESERVED_ORGANIZER_SLUGS,
  SOCIAL_PLATFORMS,
  normalizeSocialHandle,
  normalizeSocialUrl,
  organizerSlugFromName,
  type SocialPlatform,
} from '@offmap/shared';

import { getBrowserSupabase } from '@/lib/supabase/client';
import { publicPhotoUrl } from '@/lib/photo-url';
import { uploadOrganizerImage } from '@/lib/upload-photo';
import styles from './organizer-form.module.css';

// Editable public-profile fields shared by the application (/organizer/apply)
// and the profile editor (/organizer/profile).

export type ProfileDraft = {
  displayName: string;
  slug: string;
  slugTouched: boolean;
  organizerType: OrganizerType | '';
  bio: string;
  categories: string[];
  avatarPath: string | null;
  bannerPath: string | null;
  accentColor: string | null;
  socials: Record<string, string>;
};

export function profileDraftFrom(org: OrganizerRow | null): ProfileDraft {
  const socials: Record<string, string> = {};
  for (const p of SOCIAL_PLATFORMS) {
    const v = org?.[p.field];
    socials[p.id] = v ? (p.kind === 'handle' ? `@${v}` : v) : '';
  }
  return {
    displayName: org?.display_name ?? '',
    slug: org?.slug ?? '',
    slugTouched: Boolean(org),
    organizerType: org?.organizer_type ?? '',
    bio: org?.bio ?? '',
    categories: org?.categories ?? [],
    avatarPath: org?.avatar_path ?? null,
    bannerPath: org?.banner_path ?? null,
    accentColor: org?.accent_color ?? null,
    socials,
  };
}

/** Validates socials; returns the column patch or throws a readable error. */
export function socialColumns(socials: Record<string, string>): Partial<OrganizerRow> {
  const patch: Record<string, string | null> = {};
  for (const p of SOCIAL_PLATFORMS) {
    const raw = socials[p.id] ?? '';
    const value =
      p.kind === 'handle'
        ? normalizeSocialHandle(raw, p.id as 'instagram' | 'tiktok')
        : normalizeSocialUrl(raw, p.hosts);
    if (value === null) throw new Error(`That ${p.label} link doesn’t look right.`);
    patch[p.field] = value || null;
  }
  return patch as Partial<OrganizerRow>;
}

export function validateProfileBasics(d: ProfileDraft): string | null {
  if (d.displayName.trim().length < 2) return 'Add the name people know you by.';
  if (!ORGANIZER_SLUG_PATTERN.test(d.slug)) return 'Your page link needs 3–40 lowercase letters, numbers or dashes.';
  if (RESERVED_ORGANIZER_SLUGS.includes(d.slug)) return 'That page link is reserved — try another.';
  if (!d.organizerType) return 'Pick what kind of organizer you are.';
  return null;
}

type FieldsProps = {
  draft: ProfileDraft;
  onChange: (patch: Partial<ProfileDraft>) => void;
  /** null during sign-up: uploads need an account, so the picture waits until after. */
  userId: string | null;
};

export function ProfileBasicsFields({ draft, onChange, userId }: FieldsProps) {
  return (
    <>
      <label className={styles.field}>
        <span>Organizer name*</span>
        <input
          className={styles.input}
          value={draft.displayName}
          maxLength={60}
          placeholder="Your collective, band, venue or business"
          onChange={(e) => {
            const displayName = e.target.value;
            onChange(draft.slugTouched ? { displayName } : { displayName, slug: organizerSlugFromName(displayName) });
          }}
          required
        />
      </label>

      <label className={styles.field}>
        <span>Your page link*</span>
        <div className={styles.prefixed}>
          <span className={styles.prefix}>offmap/organizer/</span>
          <input
            className={styles.input}
            value={draft.slug}
            maxLength={40}
            onChange={(e) =>
              onChange({
                slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''),
                slugTouched: true,
              })
            }
            required
          />
        </div>
      </label>

      <div className={styles.field}>
        <span>What kind of organizer are you?*</span>
        <div className={styles.optionGrid} role="radiogroup" aria-label="Organizer type">
          {ORGANIZER_TYPES.map((t) => (
            <button
              key={t.id}
              type="button"
              role="radio"
              aria-checked={draft.organizerType === t.id}
              className={styles.option}
              onClick={() => onChange({ organizerType: t.id })}
            >
              {t.label}
              {t.hint ? <small>{t.hint}</small> : null}
            </button>
          ))}
        </div>
      </div>

      <label className={styles.field}>
        <span>Short bio</span>
        <textarea
          className={`${styles.input} ${styles.textarea}`}
          value={draft.bio}
          maxLength={600}
          placeholder="What are your events like? Who are they for?"
          onChange={(e) => onChange({ bio: e.target.value })}
        />
        <p className={styles.hint}>{600 - draft.bio.length} characters left · shown on your public page</p>
      </label>

      {userId ? (
        <ImageField
          label="Profile picture / logo"
          path={draft.avatarPath}
          userId={userId}
          variant="avatar"
          onChange={(avatarPath) => onChange({ avatarPath })}
        />
      ) : (
        <p className={styles.hint}>You can add a profile picture, banner and page color once your account is set up.</p>
      )}
    </>
  );
}

export function CategoryChips({
  value,
  onChange,
  max,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  max: number;
}) {
  return (
    <div className={styles.chips}>
      {CATEGORIES.map((c) => {
        const on = value.includes(c.id);
        return (
          <button
            key={c.id}
            type="button"
            className={styles.chip}
            aria-pressed={on}
            onClick={() => {
              if (on) onChange(value.filter((v) => v !== c.id));
              else if (value.length < max) onChange([...value, c.id]);
            }}
          >
            {c.label}
          </button>
        );
      })}
    </div>
  );
}

function SocialInput({
  platform,
  value,
  onChange,
}: {
  platform: SocialPlatform;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className={styles.field}>
      <span>{platform.label}</span>
      <input
        className={styles.input}
        value={value}
        placeholder={platform.placeholder}
        inputMode={platform.kind === 'url' ? 'url' : 'text'}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

/** Instagram / TikTok / website up front; music & other platforms behind a toggle. */
export function SocialFields({
  socials,
  onChange,
}: {
  socials: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
}) {
  const primary = SOCIAL_PLATFORMS.filter((p) => ['instagram', 'tiktok', 'website'].includes(p.id));
  const more = SOCIAL_PLATFORMS.filter((p) => !['instagram', 'tiktok', 'website'].includes(p.id));
  const [showMore, setShowMore] = useState(() => more.some((p) => socials[p.id]));
  const set = (id: string) => (v: string) => onChange({ ...socials, [id]: v });

  return (
    <>
      <div className={styles.row}>
        {primary.slice(0, 2).map((p) => (
          <SocialInput key={p.id} platform={p} value={socials[p.id] ?? ''} onChange={set(p.id)} />
        ))}
      </div>
      <SocialInput platform={primary[2]} value={socials[primary[2].id] ?? ''} onChange={set(primary[2].id)} />
      {showMore ? (
        <div className={styles.row}>
          {more.map((p) => (
            <SocialInput key={p.id} platform={p} value={socials[p.id] ?? ''} onChange={set(p.id)} />
          ))}
        </div>
      ) : (
        <button
          type="button"
          className={styles.linkButton}
          style={{ alignSelf: 'flex-start' }}
          onClick={() => setShowMore(true)}
        >
          + SoundCloud, Spotify, YouTube, Bandcamp, Facebook
        </button>
      )}
    </>
  );
}

export function ImageField({
  label,
  path,
  userId,
  variant,
  folder = 'organizer',
  onChange,
}: {
  label: string;
  path: string | null;
  userId: string;
  variant: 'avatar' | 'banner' | 'flyer';
  folder?: 'organizer' | 'organizer-event';
  onChange: (path: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = publicPhotoUrl(path);
  const previewClass =
    variant === 'avatar' ? styles.avatarPreview : variant === 'banner' ? styles.bannerPreview : styles.flyerPreview;

  async function handleFile(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const newPath = await uploadOrganizerImage(
        getBrowserSupabase(),
        file,
        userId,
        folder,
        variant === 'avatar' ? 600 : 1600
      );
      onChange(newPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.field}>
      <span>{label}</span>
      <div
        className={styles.imagePick}
        style={variant === 'banner' ? { flexDirection: 'column', alignItems: 'stretch' } : undefined}
      >
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt="" className={previewClass} />
        ) : (
          <div className={previewClass} aria-hidden="true" />
        )}
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <label className={styles.fileLabel}>
            {busy ? 'Uploading…' : url ? 'Replace' : 'Upload'}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
              disabled={busy}
              onChange={(e) => handleFile(e.target.files?.[0])}
            />
          </label>
          {url ? (
            <button type="button" className={styles.linkButton} onClick={() => onChange(null)}>
              Remove
            </button>
          ) : null}
        </div>
      </div>
      {error ? <p className={styles.error}>{error}</p> : null}
    </div>
  );
}
