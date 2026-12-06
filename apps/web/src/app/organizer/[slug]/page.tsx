import type { CSSProperties } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CalendarBlankIcon, LightningIcon, SealCheckIcon } from '@phosphor-icons/react/ssr';
import {
  getEventById,
  getOrganizerBySlug,
  getOrganizerPhotoWall,
  getOrganizerUpcomingDrops,
  getOrganizerUpcomingEvents,
} from '@offmap/db';
import { getCategoryMeta, organizerSocialLinks, organizerTypeLabel, toOffmapEvent } from '@offmap/shared';

import { EventCard } from '@/components/home/event-card';
import { DropCountdown } from '@/components/organizer/drop-countdown';
import { FollowButton } from '@/components/organizer/follow-button';
import { MusicPlayer } from '@/components/organizer/music-player';
import { SocialLinks } from '@/components/organizer/social-links';
import { CardRail } from '@/components/ui/card-rail';
import { EmptyState } from '@/components/ui/empty-state';
import { Pill } from '@/components/ui/pill';
import { getServerSupabase } from '@/lib/supabase/server';
import { publicPhotoUrl } from '@/lib/photo-url';

import styles from './page.module.css';

export const revalidate = 300;

type PageProps = { params: Promise<{ slug: string }> };

async function load(slug: string) {
  const supabase = await getServerSupabase();
  const organizer = await getOrganizerBySlug(supabase, slug);
  // RLS returns approved organizers to everyone and any status to the owner,
  // so an owner can preview their page before approval.
  return { supabase, organizer };
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const { organizer } = await load(slug);
  if (!organizer) return { title: 'Organizer not found — OFFMAP' };
  return { title: `${organizer.display_name} — OFFMAP`, description: organizer.bio ?? undefined };
}

export default async function OrganizerPublicPage({ params }: PageProps) {
  const { slug } = await params;
  const { supabase, organizer } = await load(slug);
  if (!organizer) notFound();

  const [eventRows, drops, photos, pinnedRow] = await Promise.all([
    getOrganizerUpcomingEvents(supabase, organizer.id),
    getOrganizerUpcomingDrops(supabase, organizer.id).catch(() => []),
    getOrganizerPhotoWall(supabase, organizer.id, 18).catch(() => []),
    organizer.pinned_event_id ? getEventById(supabase, organizer.pinned_event_id).catch(() => null) : Promise.resolve(null),
  ]);
  const pinned = pinnedRow ? toOffmapEvent(pinnedRow) : null;
  const events = eventRows.map(toOffmapEvent).filter((e) => e.id !== pinned?.id);
  const banner = publicPhotoUrl(organizer.banner_path);
  const avatar = publicPhotoUrl(organizer.avatar_path);
  const accent = organizer.accent_color ?? 'var(--color-mint)';
  const initial = organizer.display_name.trim().charAt(0).toUpperCase();

  return (
    <main className={`container ${styles.page}`} style={{ '--accent': accent } as CSSProperties}>
      {organizer.status !== 'approved' ? (
        <p className={styles.preview}>Preview — only you can see this page until your account is approved.</p>
      ) : null}

      <header className={styles.header}>
        <div className={styles.banner}>
          {banner ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={banner} alt="" />
          ) : null}
        </div>
        <div className={styles.identity}>
          {avatar ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={avatar} alt="" className={styles.avatar} />
          ) : (
            <span className={`${styles.avatar} ${styles.avatarFallback}`} aria-hidden="true">
              {initial}
            </span>
          )}
          <div className={styles.nameBlock}>
            <span className={styles.type}>{organizerTypeLabel(organizer.organizer_type)}</span>
            <h1 className={styles.name}>
              {organizer.display_name}
              {organizer.verified ? (
                <SealCheckIcon weight="fill" size={22} className={styles.verified} aria-label="Verified organizer" />
              ) : null}
            </h1>
          </div>
        </div>
        {organizer.bio ? <p className={styles.bio}>{organizer.bio}</p> : null}
        {organizer.categories.length > 0 ? (
          <div className={styles.pills}>
            {organizer.categories.map((c) => {
              const meta = getCategoryMeta(c);
              return meta ? (
                <Pill key={c} accent={meta.accent}>
                  {meta.shortLabel}
                </Pill>
              ) : null;
            })}
          </div>
        ) : null}
        <div className={styles.actions}>
          <FollowButton organizerId={organizer.id} organizerName={organizer.display_name} initialCount={organizer.follower_count} />
          <SocialLinks links={organizerSocialLinks(organizer)} />
        </div>
      </header>

      <MusicPlayer organizer={organizer} />

      {drops.length > 0 ? (
        <section className={styles.drops} aria-label="Upcoming drops">
          {drops.map((d) => (
            <div key={d.event_id} className={styles.drop}>
              <LightningIcon weight="fill" size={22} className={styles.dropIcon} />
              <div className={styles.dropText}>
                <span className={styles.dropLabel}>New drop</span>
                <strong>{d.title}</strong>
              </div>
              <div className={styles.dropClock}>
                drops in <DropCountdown publishAt={d.publish_at} />
              </div>
            </div>
          ))}
          <p className={styles.dropHint}>Follow {organizer.display_name} to get notified the second it drops.</p>
        </section>
      ) : null}

      {pinned ? (
        <CardRail title="Featured" layout="grid">
          <EventCard event={pinned} />
        </CardRail>
      ) : null}

      {events.length > 0 || pinned ? (
        events.length > 0 ? (
          <CardRail title="Upcoming" subtitle={`${events.length} event${events.length === 1 ? '' : 's'}`} layout="grid">
            {events.map((event) => (
              <EventCard key={event.id} event={event} />
            ))}
          </CardRail>
        ) : null
      ) : (
        <EmptyState
          icon={<CalendarBlankIcon weight="duotone" size={32} />}
          title="No upcoming events"
          subtitle={`Follow ${organizer.display_name} on their socials to hear about the next one.`}
        />
      )}

      {photos.length > 0 ? (
        <section className={styles.photoSection}>
          <h2 className={styles.sectionTitle}>From past events</h2>
          <p className={styles.sectionSub}>Photos people shared from {organizer.display_name}’s events.</p>
          <div className={styles.photoWall}>
            {photos.map((p) => {
              const img = (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={publicPhotoUrl(p.storage_path) ?? ''} alt={`Photo from ${p.event_title}`} loading="lazy" />
              );
              return p.event_visible ? (
                <Link key={p.photo_id} href={`/event/${p.event_id}`} className={styles.photo} title={p.event_title}>
                  {img}
                </Link>
              ) : (
                <div key={p.photo_id} className={styles.photo} title={p.event_title}>
                  {img}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      <p className={styles.footer}>
        Run events too? <Link href="/organizer/apply">Become an organizer on OFFMAP</Link>
      </p>
    </main>
  );
}
