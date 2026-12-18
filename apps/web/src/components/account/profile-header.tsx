'use client';

import Link from 'next/link';
import { ArrowUpRightIcon, GearSixIcon, SealCheckIcon, SignOutIcon } from '@phosphor-icons/react/ssr';
import type { OrganizerRow, ProfileRow } from '@offmap/db';
import { organizerTypeLabel, type CategoryMeta } from '@offmap/shared';

import { publicPhotoUrl } from '@/lib/photo-url';

import { Pill } from '@/components/ui/pill';
import { mapMakerStatus } from '@/lib/map-maker';
import type { ExplorerLevel } from '@/lib/use-profile-activity';
import styles from './profile-header.module.css';

const MEMBER_SINCE = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric' });

type ProfileHeaderProps = {
  profile: ProfileRow | null;
  fallbackName: string;
  level: ExplorerLevel;
  topCategories: CategoryMeta[];
  loading: boolean;
  onOpenSettings: () => void;
  children?: React.ReactNode; // the stats bar, framed inside the same card
  /** Approved organizer: header shows the organizer identity instead of explorer stats. */
  organizer?: OrganizerRow | null;
  /** Approved community submissions — earns the Map Maker badge. */
  mapMakerCount?: number;
};

export function ProfileHeader({
  profile,
  fallbackName,
  level,
  topCategories,
  loading,
  onOpenSettings,
  children,
  organizer = null,
  mapMakerCount = 0,
}: ProfileHeaderProps) {
  const mapMaker = mapMakerStatus(mapMakerCount);
  const displayName = organizer?.display_name || profile?.display_name || profile?.username || fallbackName;
  const initial = displayName.trim().charAt(0).toUpperCase() || '?';
  const avatarUrl = organizer ? publicPhotoUrl(organizer.avatar_path) : profile?.avatar_url;

  return (
    <section className={styles.card}>
      <div className={styles.glow} aria-hidden="true" />
      <div className={styles.top}>
        <div className={styles.avatarWrap}>
          {avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={avatarUrl} alt="" className={styles.avatar} />
          ) : (
            <span className={`${styles.avatar} ${styles.avatarFallback}`} aria-hidden="true">
              {initial}
            </span>
          )}
        </div>

        <div className={styles.identity}>
          <div className={styles.metaRow}>
            <span className={styles.levelBadge}>
              {organizer ? (
                <>
                  Organizer{organizer.verified ? <SealCheckIcon weight="fill" size={12} aria-label="Verified" /> : null}
                </>
              ) : loading ? (
                'Explorer'
              ) : (
                level.name
              )}
            </span>
            {!organizer && mapMaker.tier ? (
              <span className={styles.mapMakerBadge} title={mapMaker.tier.blurb}>
                {mapMaker.tier.name}
              </span>
            ) : null}
            {profile?.created_at ? (
              <span className={styles.since}>Member since {MEMBER_SINCE.format(new Date(profile.created_at))}</span>
            ) : null}
          </div>
          <h1 className={styles.name}>
            {displayName}
            {profile?.username && profile.display_name ? (
              <span className={styles.handle}>@{profile.username}</span>
            ) : null}
          </h1>
          {organizer ? (
            <p className={styles.tagline}>
              {organizerTypeLabel(organizer.organizer_type)} ·{' '}
              <Link href={`/organizer/${organizer.slug}`} className={styles.publicLink}>
                View public page <ArrowUpRightIcon size={12} weight="bold" />
              </Link>
            </p>
          ) : topCategories.length > 0 ? (
            <div className={styles.vibes}>
              <span className={styles.vibesLabel}>Your vibe</span>
              {topCategories.map((c) => (
                <Pill key={c.id} accent={c.accent}>
                  {c.shortLabel}
                </Pill>
              ))}
            </div>
          ) : (
            <p className={styles.tagline}>Your corner of the city, mapped one spot at a time.</p>
          )}
        </div>

        <div className={styles.actions}>
          <button type="button" className={styles.settingsButton} onClick={onOpenSettings} data-tour="profile-settings">
            <GearSixIcon size={15} weight="bold" />
            Account settings
          </button>
          <form action="/auth/sign-out" method="post">
            <button type="submit" className={styles.logoutButton}>
              <SignOutIcon size={15} weight="bold" />
              Log out
            </button>
          </form>
        </div>
      </div>

      {children}
    </section>
  );
}
