import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import QRCode from 'qrcode';
import { formatEventDateTime, formatPrice, resolveDisplayImageUrl } from '@offmap/shared';

import { getEventForPromo } from '@/lib/event-for-promo';
import { requireApprovedOrganizer } from '@/lib/organizer-auth';
import { PrintButton } from './print-button';

import styles from './page.module.css';

export const metadata: Metadata = { title: 'QR poster — OFFMAP', robots: { index: false } };

type PageProps = { params: Promise<{ id: string }> };

// Printable flyer with a QR code that opens the event tagged ref=qr, so
// scans show up as their own traffic source in the dashboard.
export default async function PosterPage({ params }: PageProps) {
  const { id } = await params;
  const session = await requireApprovedOrganizer();
  if (!session.ok) redirect(`/sign-in?next=/organizer/events/${id}/poster`);
  const eventId = Number(id);
  if (!Number.isInteger(eventId)) notFound();
  const promo = await getEventForPromo(eventId);
  if (!promo || !promo.ownedByViewer) notFound();
  const { event, organizer } = promo;

  const h = await headers();
  const origin = `${h.get('x-forwarded-proto') ?? 'http'}://${h.get('host')}`;
  const url = `${origin}/event/${event.id}?ref=qr`;
  const qrSvg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#111111', light: '#ffffff' } });
  const flyer =
    resolveDisplayImageUrl(event, process.env.NEXT_PUBLIC_SUPABASE_URL ?? '') ??
    resolveDisplayImageUrl(event.venues, process.env.NEXT_PUBLIC_SUPABASE_URL ?? '');

  return (
    <main className={styles.page}>
      <div className={styles.toolbar}>
        <p>Print this (or save as PDF) and put it up anywhere — scans are tracked as “Flyer / QR”.</p>
        <PrintButton />
      </div>
      <article className={styles.poster} style={{ ['--accent' as string]: organizer?.accent_color ?? '#a874d8' }}>
        {flyer ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={flyer} alt="" className={styles.flyer} />
        ) : null}
        <h1 className={styles.title}>{event.title}</h1>
        <p className={styles.when}>{formatEventDateTime(event.start_time, event.end_time, event.event_kind)}</p>
        <p className={styles.where}>
          {event.venues?.name}
          {event.venues?.address ? ` · ${event.venues.address}` : ''}
        </p>
        <p className={styles.price}>
          {formatPrice(event.price_text, event.is_free)}
          {organizer ? ` · presented by ${organizer.display_name}` : ''}
        </p>
        <div className={styles.qrRow}>
          <div className={styles.qr} dangerouslySetInnerHTML={{ __html: qrSvg }} />
          <div>
            <p className={styles.scan}>Scan for tickets & details</p>
            <p className={styles.brand}>
              OFFMAP<span>.</span>
            </p>
            {organizer?.instagram_handle ? <p className={styles.handle}>@{organizer.instagram_handle}</p> : null}
          </div>
        </div>
      </article>
    </main>
  );
}
