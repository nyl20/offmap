import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getMarket, organizerSocialLinks } from '@offmap/shared';

import { EventEditor } from '@/components/organizer/event-editor';
import { EMPTY_EVENT } from '@/components/organizer/event-editor-types';
import { requireApprovedOrganizer } from '@/lib/organizer-auth';
import { editorInitialFromEvent } from '@/lib/organizer-editor-initial';
import { getOwnedEvent } from '@/lib/organizer-events';
import { getAdminSupabase } from '@/lib/supabase/admin';

import styles from '../../page.module.css';

export const metadata: Metadata = { title: 'Post an event — OFFMAP' };

type PageProps = { searchParams: Promise<{ from?: string }> };

export default async function NewOrganizerEventPage({ searchParams }: PageProps) {
  const session = await requireApprovedOrganizer();
  if (!session.ok) redirect(session.status === 401 ? '/sign-in?next=/organizer/events/new' : '/account');

  const market = getMarket(session.organizer.market) ?? getMarket('nyc')!;
  const { from } = await searchParams;
  const sourceId = Number(from);
  const source =
    Number.isInteger(sourceId) && sourceId > 0
      ? await getOwnedEvent(getAdminSupabase(), sourceId, session.organizer.id)
      : null;

  return (
    <main className="container">
      <Link href="/account" className={styles.back}>
        ← Dashboard
      </Link>
      <div className={styles.hero} style={{ paddingTop: 12 }}>
        <h1 className={styles.heroTitle}>{source ? 'Duplicate event' : 'Post an event'}</h1>
        <p className={styles.heroSubtitle}>
          {source
            ? 'Everything’s copied over — just pick the new date.'
            : `Goes live on the ${market.shortName} map right away, presented by ${session.organizer.display_name}.`}
        </p>
      </div>
      <EventEditor
        mode="create"
        userId={session.user.id}
        market={market.slug}
        marketName={market.displayName}
        initial={source ? editorInitialFromEvent(source, market.timezone, true) : EMPTY_EVENT}
        hasFallbackLink={organizerSocialLinks(session.organizer).length > 0}
      />
    </main>
  );
}
