'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { BellIcon, BookmarkSimpleIcon, HouseIcon, MapPinIcon, PlusIcon, UserIcon } from '@phosphor-icons/react/ssr';

import { SegmentedToggle } from '@/components/ui/segmented-toggle';
import { useAuth } from '@/lib/auth-context';
import { MarketSwitcher } from './market-switcher';
import styles from './site-header.module.css';

const NAV_ITEMS = [
  { key: '/suggest', label: 'Suggest an event or place', href: '/suggest', icon: <PlusIcon weight="bold" size={18} /> },
  { key: '/', label: 'Home', href: '/', icon: <HouseIcon weight="regular" size={18} /> },
  { key: '/discover', label: 'Discover', href: '/discover', icon: <MapPinIcon weight="regular" size={18} /> },
  { key: '/saved', label: 'Saved', href: '/saved', icon: <BookmarkSimpleIcon weight="regular" size={18} /> },
];

export function SiteHeader() {
  const pathname = usePathname();
  const { user, loading } = useAuth();
  const isAccountActive = pathname.startsWith('/account') || pathname.startsWith('/sign-in');
  const isNotifActive = pathname.startsWith('/notifications');
  // Falls back to '' (not '/discover') whenever a nav tab shouldn't light up:
  // routes outside the three nav items (e.g. /account, /sign-in,
  // /notifications) — '' can't match any NAV_ITEMS key, so none of the tabs
  // lights up alongside the profile/bell icon.
  const activeKey =
    isAccountActive || isNotifActive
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

        <SegmentedToggle items={NAV_ITEMS} activeKey={activeKey} aria-label="Primary" />

        <div className={styles.actions}>
          <Link
            href="/notifications"
            className={`${styles.iconBtn} ${isNotifActive ? styles.iconBtnActive : ''}`}
            aria-label="Notifications"
          >
            <BellIcon weight="regular" size={18} />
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
