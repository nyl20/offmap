import { BellIcon } from '@phosphor-icons/react/ssr';

import { EmptyState } from '@/components/ui/empty-state';
import { getServerSupabase } from '@/lib/supabase/server';

import styles from './page.module.css';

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

  return (
    <main className="container">
      <div className={styles.hero}>
        <h1 className={styles.heroTitle}>Notifications</h1>
        <p className={styles.heroSubtitle}>Updates on events and places you follow.</p>
      </div>
      <EmptyState
        icon={<BellIcon weight="duotone" size={32} />}
        title="No notifications yet"
        subtitle="We'll let you know when there's something new."
      />
    </main>
  );
}
