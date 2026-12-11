'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { upsertOrganizer, type OrganizerRow } from '@offmap/db';

import { publicPhotoUrl } from '@/lib/photo-url';
import { getBrowserSupabase } from '@/lib/supabase/client';
import {
  CategoryChips,
  ImageField,
  ProfileBasicsFields,
  SocialFields,
  profileDraftFrom,
  socialColumns,
  validateProfileBasics,
} from './organizer-fields';
import styles from './organizer-form.module.css';

// Preset page colors: each reads on both the dark and light themes as a
// banner tint and link accent.
const PIN_EMOJI_SUGGESTIONS = ['🎧', '🎸', '🎤', '🪩', '🎨', '🍸', '🌿', '🛍️', '📚', '🔥', '✨', '🎟️'];

export const ACCENT_PRESETS = ['#a874d8', '#e2694f', '#395d52', '#3d7f3c', '#2f6fd6', '#d6457f', '#1f9e9a', '#8a5a2b'];

export function ProfileEditor({ organizer, userId }: { organizer: OrganizerRow; userId: string }) {
  const router = useRouter();
  const [draft, setDraft] = useState(() => profileDraftFrom(organizer));
  const patch = (p: Partial<typeof draft>) => setDraft((prev) => ({ ...prev, ...p }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pinStyle, setPinStyle] = useState(organizer.map_pin_style);
  const [pinEmoji, setPinEmoji] = useState(organizer.map_pin_emoji ?? '🎧');
  const [showPlayer, setShowPlayer] = useState(organizer.show_music_player);
  const avatarUrl = publicPhotoUrl(draft.avatarPath);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    const problem = validateProfileBasics(draft);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const socials = socialColumns(draft.socials);
      if (!socials.instagram_handle && !socials.tiktok_handle && !socials.website_url) {
        throw new Error('Keep at least one of Instagram, TikTok or a website.');
      }
      await upsertOrganizer(getBrowserSupabase(), userId, {
        display_name: draft.displayName.trim(),
        slug: draft.slug,
        organizer_type: draft.organizerType || organizer.organizer_type,
        bio: draft.bio.trim() || null,
        categories: draft.categories,
        avatar_path: draft.avatarPath,
        banner_path: draft.bannerPath,
        accent_color: draft.accentColor,
        map_pin_style: pinStyle === 'logo' && !draft.avatarPath ? 'default' : pinStyle,
        map_pin_emoji: pinStyle === 'emoji' ? pinEmoji.trim().slice(0, 16) || null : organizer.map_pin_emoji,
        show_music_player: showPlayer,
        ...socials,
      });
      setSaved(true);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className={styles.card} onSubmit={submit} noValidate>
      <p className={styles.subhead}>Profile</p>
      <ProfileBasicsFields draft={draft} onChange={patch} userId={userId} />
      {draft.slug !== organizer.slug ? (
        <p className={styles.notice}>Changing your page link breaks links you’ve already shared to the old one.</p>
      ) : null}

      <div className={styles.field}>
        <span>Kinds of events you post</span>
        <CategoryChips value={draft.categories} onChange={(categories) => patch({ categories })} max={5} />
      </div>

      <p className={styles.subhead}>Socials</p>
      <p className={styles.hint} style={{ marginTop: -10 }}>Shown on your page and on every event you post.</p>
      <SocialFields socials={draft.socials} onChange={(socials) => patch({ socials })} />

      <p className={styles.subhead}>Make it yours</p>
      <ImageField
        label="Banner image"
        path={draft.bannerPath}
        userId={userId}
        variant="banner"
        onChange={(bannerPath) => patch({ bannerPath })}
      />
      <div className={styles.field}>
        <span>Page color</span>
        <div className={styles.colorRow} role="radiogroup" aria-label="Page color">
          {ACCENT_PRESETS.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={draft.accentColor === c}
              aria-label={c}
              className={styles.swatch}
              style={{ background: c }}
              onClick={() => patch({ accentColor: c })}
            />
          ))}
          <button
            type="button"
            className={styles.linkButton}
            aria-pressed={draft.accentColor === null}
            onClick={() => patch({ accentColor: null })}
          >
            Default
          </button>
        </div>
      </div>

      <div className={styles.field}>
        <span>Map pin for your events</span>
        <div className={styles.pinRow}>
          <span
            className={styles.pinPreview}
            style={{ background: draft.accentColor ?? '#a874d8' }}
            aria-label="Pin preview"
          >
            {pinStyle === 'emoji' ? (
              pinEmoji
            ) : pinStyle === 'logo' && avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={avatarUrl} alt="" />
            ) : (
              <span className={styles.pinDot} />
            )}
          </span>
          <div className={styles.chips} role="radiogroup" aria-label="Map pin style">
            {(['default', 'emoji', 'logo'] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={pinStyle === k}
                className={styles.chip}
                disabled={k === 'logo' && !draft.avatarPath}
                onClick={() => setPinStyle(k)}
              >
                {k === 'default' ? 'Standard dot' : k === 'emoji' ? 'Emoji' : 'My logo'}
              </button>
            ))}
          </div>
        </div>
        {pinStyle === 'emoji' ? (
          <div className={styles.chips}>
            <input
              className={styles.input}
              style={{ width: 90, textAlign: 'center', fontSize: 20 }}
              value={pinEmoji}
              maxLength={8}
              aria-label="Pin emoji"
              onChange={(e) => setPinEmoji(e.target.value)}
            />
            {PIN_EMOJI_SUGGESTIONS.map((e) => (
              <button key={e} type="button" className={styles.chip} aria-pressed={pinEmoji === e} onClick={() => setPinEmoji(e)}>
                {e}
              </button>
            ))}
          </div>
        ) : null}
        <p className={styles.hint}>Your upcoming events show on the map with this pin, in your page color.</p>
      </div>

      <label className={styles.checkbox}>
        <input type="checkbox" checked={showPlayer} onChange={(e) => setShowPlayer(e.target.checked)} />
        <span>Show a Spotify / SoundCloud player on my page (uses the links above)</span>
      </label>

      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      {saved ? <p className={styles.hint}>Saved.</p> : null}

      <div className={styles.actions}>
        <Link href={`/organizer/${draft.slug || organizer.slug}`} className={styles.linkButton}>
          View public page
        </Link>
        <button type="submit" className={styles.primaryButton} disabled={saving}>
          {saving ? 'Saving…' : 'Save profile'}
        </button>
      </div>
    </form>
  );
}
