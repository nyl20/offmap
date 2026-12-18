import Link from 'next/link';
import { BellIcon } from '@phosphor-icons/react/ssr';
import { getMyNotifications, type NotificationWithContextRow } from '@offmap/db';

import { MarkNotificationsRead } from '@/components/notifications/mark-read';
import { EmptyState } from '@/components/ui/empty-state';
import { publicPhotoUrl } from '@/lib/photo-url';
import { getServerSupabase } from '@/lib/supabase/server';

import styles from './page.module.css';

const WHEN = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
const EVENT_DAY = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'America/New_York' });

function describe(n: NotificationWithContextRow): { text: React.ReactNode; href: string | null } {
  const org = n.organizers?.display_name ?? 'An organizer';
  const ev = n.events;
  switch (n.kind) {
    case 'new_event':
      return {
        text: (
          <>
            <strong>{org}</strong> posted {ev ? <strong>{ev.title}</strong> : 'a new event'}
            {ev ? ` · ${EVENT_DAY.format(new Date(ev.start_time))}` : ''}
          </>
        ),
        href: ev ? `/event/${ev.id}` : n.organizers ? `/organizer/${n.organizers.slug}` : null,
      };
    case 'cohost_invite':
      return {
        text: (
          <>
            <strong>{org}</strong> invited you to co-host {ev ? <strong>{ev.title}</strong> : 'an event'}
          </>
        ),
        href: '/account#cohost-invites',
      };
    case 'organizer_approved':
      return { text: <>Your organizer account is approved — post your first event!</>, href: '/organizer/events/new' };
    case 'organizer_rejected':
      return { text: <>Your organizer application wasn’t approved{n.body ? `: ${n.body}` : '.'}</>, href: '/organizer/apply' };
    case 'organizer_suspended':
      return { text: <>Your organizer account was suspended{n.body ? `: ${n.body}` : '.'}</>, href: '/account' };
    // body = the submission's name (see admin_review_submission).
    case 'submission_approved': {
      const name = n.venues?.name ?? ev?.title ?? n.body ?? 'Your suggestion';
      return {
        text: (
          <>
            🎉 <strong>{name}</strong> is on the map, thanks to you!
          </>
        ),
        href: n.venue_id ? `/venue/${n.venue_id}` : n.event_id ? `/event/${n.event_id}` : '/account',
      };
    }
    case 'submission_duplicate': {
      const name = n.venues?.name ?? ev?.title ?? n.body ?? 'your suggestion';
      return {
        text: (
          <>
            Thanks for suggesting <strong>{name}</strong> — it was already on the map, so you’ve got good taste.
          </>
        ),
        href: n.venue_id ? `/venue/${n.venue_id}` : n.event_id ? `/event/${n.event_id}` : null,
      };
    }
    default:
      return { text: 'Update', href: null };
  }
}

export default async function NotificationsPage() {
  const supabase = await getServerSupabase();
  const { data } = await supabase.auth.getUser();

  if (!data.user) {
    return (
      <main className={styles.signedOut}>
        <p className={styles.message}>
          Please sign in or sign up in order to receive notifications on future events and places
        </p>
      </main>
    );
  }

  const notifications = await getMyNotifications(supabase).catch(() => []);
  const hasUnread = notifications.some((n) => !n.read_at);

  return (
    <main className="container">
      <div className={styles.hero}>
        <h1 className={styles.heroTitle}>Notifications</h1>
        <p className={styles.heroSubtitle}>New events from organizers you follow, and updates on your account.</p>
      </div>
      {hasUnread ? <MarkNotificationsRead /> : null}
      {notifications.length === 0 ? (
        <EmptyState
          icon={<BellIcon weight="duotone" size={32} />}
          title="No notifications yet"
          subtitle="Follow organizers from their page or any event they post — you'll hear about their next one here."
        />
      ) : (
        <ul className={styles.list}>
          {notifications.map((n) => {
            const { text, href } = describe(n);
            const avatar = publicPhotoUrl(n.organizers?.avatar_path);
            const body = (
              <>
                {avatar ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={avatar} alt="" className={styles.avatar} />
                ) : (
                  <span className={styles.avatar} aria-hidden="true">
                    {(n.organizers?.display_name ?? 'O').charAt(0)}
                  </span>
                )}
                <span className={styles.text}>
                  {text}
                  <time className={styles.time}>{WHEN.format(new Date(n.created_at))}</time>
                </span>
                {!n.read_at ? <span className={styles.dot} aria-label="Unread" /> : null}
              </>
            );
            return (
              <li key={n.id} className={!n.read_at ? styles.unread : undefined}>
                {href ? (
                  <Link href={href} className={styles.item}>
                    {body}
                  </Link>
                ) : (
                  <div className={styles.item}>{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
