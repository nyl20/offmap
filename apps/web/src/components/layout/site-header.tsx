'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { BellIcon, BookmarkSimpleIcon, ChartLineIcon, HouseIcon, MapPinIcon, PlusIcon, UserIcon } from '@phosphor-icons/react/ssr';
import { getMyOrganizer } from '@offmap/db';

import { SegmentedToggle } from '@/components/ui/segmented-toggle';
import { useAuth } from '@/lib/auth-context';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { useUnreadNotifications } from '@/lib/unread-notifications';
import { MarketSwitcher } from './market-switcher';
import styles from './site-header.module.css';

const NAV_ITEMS = [
  { key: '/suggest', label: 'Suggest an event or place', href: '/suggest', icon: <PlusIcon weight="bold" size={18} /> },
  { key: '/', label: 'Home', href: '/', icon: <HouseIcon weight="regular" size={18} /> },
  { key: '/discover', label: 'Discover', href: '/discover', icon: <MapPinIcon weight="regular" size={18} /> },
  { key: '/saved', label: 'Saved', href: '/saved', icon: <BookmarkSimpleIcon weight="regular" size={18} /> },
];

// Approved organizers get a Dashboard tab (their /account page) in place of
// "Suggest" — they post events directly instead of suggesting them.
const ORGANIZER_NAV_ITEMS = [
  { key: 'dashboard', label: 'Organizer dashboard', href: '/account', icon: <ChartLineIcon weight="bold" size={18} /> },
  ...NAV_ITEMS.slice(1),
];

function useIsApprovedOrganizer(userId: string | null): boolean {
  const [approvedFor, setApprovedFor] = useState<string | null>(null);
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    getMyOrganizer(getBrowserSupabase(), userId)
      .then((o) => {
        if (!cancelled) setApprovedFor(o?.status === 'approved' ? userId : null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [userId]);
  return userId != null && approvedFor === userId;
}

export function SiteHeader() {
  const pathname = usePathname();
  const { user, loading } = useAuth();
  const isOrganizer = useIsApprovedOrganizer(user?.id ?? null);
  const unread = useUnreadNotifications(user?.id ?? null, pathname);
  const isDashboardActive = isOrganizer && (pathname.startsWith('/account') || pathname.startsWith('/organizer'));
  const isAccountActive = !isDashboardActive && (pathname.startsWith('/account') || pathname.startsWith('/sign-in'));
  const isNotifActive = pathname.startsWith('/notifications');
  // Falls back to '' (not '/discover') whenever a nav tab shouldn't light up:
  // routes outside the three nav items (e.g. /account, /sign-in,
  // /notifications) — '' can't match any NAV_ITEMS key, so none of the tabs
  // lights up alongside the profile/bell icon.
  const activeKey = isDashboardActive
    ? 'dashboard'
    : isAccountActive || isNotifActive
      ? ''
      : pathname === '/'
        ? '/'
        : pathname.startsWith('/discover')
          ? '/discover'
          : pathname.startsWith('/saved')
            ? '/saved'
            : pathname.startsWith('/suggest')
              ? '/suggest'
              : pathname;

  return (
    <header className={styles.header}>
      <div className={`container ${styles.inner}`}>
        <div className={styles.brandBlock}>
          <Link href="/" className={styles.brandLink}>
            <p className={styles.brand}>
              OFFMAP<span className={styles.dot}>.</span>
            </p>
          </Link>
          <span className={styles.marketWrap}>
            <MarketSwitcher />
          </span>
        </div>

        <SegmentedToggle items={isOrganizer ? ORGANIZER_NAV_ITEMS : NAV_ITEMS} activeKey={activeKey} aria-label="Primary" />

        <div className={styles.actions}>
          <Link
            href="/notifications"
            className={`${styles.iconBtn} ${isNotifActive ? styles.iconBtnActive : ''}`}
            aria-label={unread ? `Notifications (${unread} unread)` : 'Notifications'}
          >
            <BellIcon weight={unread ? 'fill' : 'regular'} size={18} />
            {unread ? <span className={styles.badge}>{unread > 9 ? '9+' : unread}</span> : null}
          </Link>
          {loading ? null : user ? (
            <Link
              href="/account"
              className={`${styles.iconBtn} ${isAccountActive ? styles.iconBtnActive : ''}`}
              aria-label="Account"
              title={user.email ?? user.phone ?? 'Signed in'}
            >
              <UserIcon weight="fill" size={18} />
            </Link>
          ) : (
            <Link
              href="/sign-in"
              className={`${styles.iconBtn} ${isAccountActive ? styles.iconBtnActive : ''}`}
              aria-label="Sign in"
            >
              <UserIcon weight="regular" size={18} />
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}
