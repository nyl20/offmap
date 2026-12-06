import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getMarket, organizerSocialLinks } from '@offmap/shared';

import { EventEditor } from '@/components/organizer/event-editor';
import { requireApprovedOrganizer } from '@/lib/organizer-auth';
import { editorInitialFromEvent } from '@/lib/organizer-editor-initial';
import { getOwnedEvent } from '@/lib/organizer-events';
import { getAdminSupabase } from '@/lib/supabase/admin';

import styles from '../../../page.module.css';

export const metadata: Metadata = { title: 'Edit event — OFFMAP' };

type PageProps = { params: Promise<{ id: string }> };

export default async function EditOrganizerEventPage({ params }: PageProps) {
  const { id } = await params;
  const session = await requireApprovedOrganizer();
  if (!session.ok) redirect(session.status === 401 ? `/sign-in?next=/organizer/events/${id}/edit` : '/account');

  const eventId = Number(id);
  if (!Number.isInteger(eventId) || eventId <= 0) notFound();
  const row = await getOwnedEvent(getAdminSupabase(), eventId, session.organizer.id);
  if (!row) notFound();

  const market = getMarket(session.organizer.market) ?? getMarket('nyc')!;

  return (
    <main className="container">
      <Link href="/account" className={styles.back}>
        ← Dashboard
      </Link>
      <div className={styles.hero} style={{ paddingTop: 12 }}>
        <h1 className={styles.heroTitle}>Edit event</h1>
        <p className={styles.heroSubtitle}>Changes show up on the map right away.</p>
      </div>
      <EventEditor
        mode="edit"
        eventId={eventId}
        userId={session.user.id}
        market={market.slug}
        marketName={market.displayName}
        initial={editorInitialFromEvent(row, market.timezone)}
        hasFallbackLink={organizerSocialLinks(session.organizer).length > 0}
      />
    </main>
  );
}
