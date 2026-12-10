'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { UserIdentity } from '@supabase/supabase-js';

import { MoonStarsIcon, SunIcon } from '@phosphor-icons/react/ssr';

import { CATEGORY_IDS, MARKET_SLUGS, MARKETS, type MarketSlug, type OffmapCategory } from '@offmap/shared';

import { useTour } from '@/components/tour/tour-provider';
import { TOURS, type TourId } from '@/components/tour/tours';
import { SegmentedToggle } from '@/components/ui/segmented-toggle';
import { useAuth } from '@/lib/auth-context';
import { useCategoryOrder } from '@/lib/category-order';
import { useMarket } from '@/lib/market-context';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { useIsApprovedOrganizer } from '@/lib/use-is-approved-organizer';
import { setTheme, useTheme, type Theme } from '@/lib/theme';
import styles from './account-experience.module.css';
import { CategoryRanker } from './category-ranker';

const LINKABLE_PROVIDERS = ['google', 'facebook'] as const;

const THEME_OPTIONS: { key: Theme; label: string; icon: React.ReactNode; swatch: 'swatchDark' | 'swatchLight' }[] = [
  { key: 'dark', label: 'Dark', icon: <MoonStarsIcon size={16} weight="bold" />, swatch: 'swatchDark' },
  { key: 'light', label: 'Light', icon: <SunIcon size={16} weight="bold" />, swatch: 'swatchLight' },
];

type AccountExperienceProps = {
  email: string | null;
  phone: string | null;
  /** 'drawer' drops the outer card chrome — the settings drawer supplies its own surface. */
  variant?: 'page' | 'drawer';
};

// Sign-in identity, linked providers, and account deletion. Lives inside the
// profile page's AccountSettingsDrawer; sign-out and the feedback board link
// moved to the profile header and the Town Square section respectively.
export function AccountExperience({ email, phone, variant = 'page' }: AccountExperienceProps) {
  const router = useRouter();
  const [identities, setIdentities] = useState<UserIdentity[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const theme = useTheme();

  useEffect(() => {
    const supabase = getBrowserSupabase();
    supabase.auth.getUserIdentities().then(({ data, error: identitiesError }) => {
      if (identitiesError) setError(identitiesError.message);
      else setIdentities(data?.identities ?? []);
    });
  }, []);

  async function handleLink(provider: 'google' | 'facebook') {
    setError(null);
    const supabase = getBrowserSupabase();
    const { error: linkError } = await supabase.auth.linkIdentity({
      provider,
      options: { redirectTo: `${window.location.origin}/account` },
    });
    if (linkError) setError(linkError.message);
  }

  async function handleUnlink(identity: UserIdentity) {
    setError(null);
    const supabase = getBrowserSupabase();
    const { error: unlinkError } = await supabase.auth.unlinkIdentity(identity);
    if (unlinkError) {
      setError(unlinkError.message);
      return;
    }
    setIdentities((prev) => prev?.filter((i) => i.identity_id !== identity.identity_id) ?? null);
  }

  async function handleDelete() {
    setDeleting(true);
    setError(null);
    try {
      const res = await fetch('/api/account/delete', { method: 'POST' });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? 'Could not delete account');
      router.push('/');
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete account');
      setDeleting(false);
    }
  }

  const linkedProviders = new Set(identities?.map((i) => i.provider));
  const canUnlink = (identities?.length ?? 0) > 1;

  return (
    <div className={variant === 'drawer' ? styles.drawerBody : styles.card}>
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>Signed in as</h2>
        <p className={styles.value}>{email ?? phone ?? 'Unknown'}</p>
      </section>

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>Appearance</h2>
        <p className={styles.hint}>Choose how OFFMAP looks on this device.</p>
        <div className={styles.themeToggle} role="radiogroup" aria-label="Color theme">
          {THEME_OPTIONS.map((option) => (
            <button
              key={option.key}
              type="button"
              role="radio"
              aria-checked={theme === option.key}
              className={`${styles.themeOption} ${theme === option.key ? styles.themeOptionActive : ''}`}
              onClick={() => setTheme(option.key)}
            >
              <span className={`${styles.themeSwatch} ${styles[option.swatch]}`} aria-hidden="true">
                {option.icon}
              </span>
              {option.label}
            </button>
          ))}
        </div>
      </section>

      <DefaultCitySection />

      <CategoryOrderSection />

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>Linked sign-in methods</h2>
        {identities === null ? (
          <p className={styles.hint}>Loading…</p>
        ) : (
          <ul className={styles.identityList}>
            {identities.map((identity) => (
              <li key={identity.identity_id} className={styles.identityRow}>
                <span className={styles.identityProvider}>{identity.provider}</span>
                {canUnlink ? (
                  <button type="button" className={styles.linkButton} onClick={() => handleUnlink(identity)}>
                    Unlink
                  </button>
                ) : null}
              </li>
            ))}
            {LINKABLE_PROVIDERS.filter((p) => !linkedProviders.has(p)).map((provider) => (
              <li key={provider} className={styles.identityRow}>
                <span className={styles.identityProvider}>{provider}</span>
                <button type="button" className={styles.linkButton} onClick={() => handleLink(provider)}>
                  Link
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <TourReplaySection />

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>Post your own events</h2>
        <p className={styles.hint}>
          Run parties, shows, workshops or a venue? Apply for an organizer account to post straight to the map and see
          how your events do.
        </p>
        <Link href="/organizer/apply" className={styles.linkButton}>
          Organizer accounts →
        </Link>
      </section>

      {error ? <p className={styles.error}>{error}</p> : null}

      <section className={`${styles.section} ${styles.dangerZone}`}>
        <h2 className={styles.sectionTitle}>Delete account</h2>
        <p className={styles.hint}>
          This permanently deletes your account and everything saved to it. This can&apos;t be undone.
        </p>
        {confirmingDelete ? (
          <div className={styles.confirmRow}>
            <button type="button" className={styles.dangerButton} onClick={handleDelete} disabled={deleting}>
              {deleting ? 'Deleting…' : 'Yes, delete my account'}
            </button>
            <button type="button" className={styles.linkButton} onClick={() => setConfirmingDelete(false)}>
              Cancel
            </button>
          </div>
        ) : (
          <button type="button" className={styles.dangerButton} onClick={() => setConfirmingDelete(true)}>
            Delete account
          </button>
        )}
      </section>
    </div>
  );
}

const CITY_ITEMS = MARKET_SLUGS.map((slug) => ({ key: slug, label: MARKETS[slug].displayName }));

// Edits the city picked at sign-up (profiles.default_market). Saves on
// click, like the theme toggle — there's nothing to draft with one choice.
function DefaultCitySection() {
  const { defaultMarket, saveDefaultMarket } = useMarket();
  const [pending, setPending] = useState<MarketSlug | null>(null);
  const [status, setStatus] = useState<{ kind: 'saved' | 'error'; message: string } | null>(null);

  async function handleChange(key: string) {
    const next = key as MarketSlug;
    if (next === defaultMarket || pending) return;
    setPending(next);
    setStatus(null);
    try {
      await saveDefaultMarket(next);
      setStatus({ kind: 'saved', message: `Saved — OFFMAP will open to ${MARKETS[next].displayName}.` });
    } catch (err) {
      setStatus({ kind: 'error', message: err instanceof Error ? err.message : 'Could not save your city.' });
    } finally {
      setPending(null);
    }
  }

  return (
    <section className={styles.section}>
      <h2 className={styles.sectionTitle}>Your city</h2>
      <p className={styles.hint}>
        {defaultMarket
          ? 'OFFMAP opens to this city whenever you’re signed in. You can still switch cities from the header.'
          : 'Pick the city OFFMAP opens to whenever you’re signed in.'}
      </p>
      <SegmentedToggle
        items={CITY_ITEMS}
        activeKey={pending ?? defaultMarket ?? ''}
        onChange={handleChange}
        aria-label="Your city"
      />
      {status ? <p className={status.kind === 'error' ? styles.error : styles.hint}>{status.message}</p> : null}
    </section>
  );
}

function sameOrder(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

// Edits the ranking picked at sign-up (profiles.category_order). Works on a
// local draft so dragging around doesn't reshuffle Home/Discover until Save.
function CategoryOrderSection() {
  const { order, save } = useCategoryOrder();
  const [draft, setDraft] = useState<OffmapCategory[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ kind: 'saved' | 'error'; message: string } | null>(null);

  const current = draft ?? order;
  const dirty = !sameOrder(current, order);
  const isDefault = sameOrder(current, CATEGORY_IDS);

  function update(next: OffmapCategory[]) {
    setDraft(next);
    setStatus(null);
  }

  async function handleSave() {
    setSaving(true);
    setStatus(null);
    try {
      await save(current);
      setDraft(null);
      setStatus({ kind: 'saved', message: 'Saved — your pages now follow this order.' });
    } catch (err) {
      setStatus({ kind: 'error', message: err instanceof Error ? err.message : 'Could not save your order.' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={styles.section}>
      <h2 className={styles.sectionTitle}>Your categories</h2>
      <p className={styles.hint}>
        Rank what you want to see first. The order sets the category chips and rails on Home and the filters on the
        map.
      </p>
      <CategoryRanker value={current} onChange={update} />
      <div className={styles.confirmRow}>
        <button type="button" className={styles.primaryButton} onClick={handleSave} disabled={!dirty || saving}>
          {saving ? 'Saving…' : 'Save order'}
        </button>
        {dirty ? (
          <button type="button" className={styles.linkButton} onClick={() => update(order)} disabled={saving}>
            Cancel
          </button>
        ) : null}
        {!isDefault ? (
          <button type="button" className={styles.linkButton} onClick={() => update([...CATEGORY_IDS])} disabled={saving}>
            Reset to default
          </button>
        ) : null}
      </div>
      {status ? <p className={status.kind === 'error' ? styles.error : styles.hint}>{status.message}</p> : null}
    </section>
  );
}

// Replays the guided tours. Starting one closes this drawer (it listens for
// TOUR_START_EVENT) and navigates to the tour's page if needed.
function TourReplaySection() {
  const { start } = useTour();
  const { user } = useAuth();
  const isOrganizer = useIsApprovedOrganizer(user?.id ?? null);
  const tours: TourId[] = ['welcome', 'discover', isOrganizer ? 'organizer' : 'member'];

  return (
    <section className={styles.section}>
      <h2 className={styles.sectionTitle}>Tours</h2>
      <p className={styles.hint}>Take a quick look around again.</p>
      <div className={styles.tourButtons}>
        {tours.map((id) => (
          <button key={id} type="button" className={styles.tourButton} onClick={() => start(id)}>
            {TOURS[id].label}
          </button>
        ))}
      </div>
    </section>
  );
}
