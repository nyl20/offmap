'use client';

import { CalendarPlusIcon, GoogleLogoIcon } from '@phosphor-icons/react/ssr';
import { DEFAULT_MARKET_SLUG, MARKETS } from '@offmap/shared';

import { downloadIcs, googleCalendarUrl, type CalendarEvent } from '@/lib/ics';
import { marketForPoint } from '@/lib/market-for-point';
import { ExternalLink } from '@/components/ui/external-link';
import styles from './add-to-calendar.module.css';

type AddToCalendarProps = {
  event: CalendarEvent;
  /** The venue's location, to pick the right city's time zone. */
  point?: { lat: number; lng: number } | null;
};

export function AddToCalendar({ event, point }: AddToCalendarProps) {
  const market = (point ? marketForPoint(point) : null) ?? DEFAULT_MARKET_SLUG;
  const timeZone = MARKETS[market].timezone;
  return (
    <div className={styles.row}>
      <button type="button" className={styles.button} onClick={() => downloadIcs(event, timeZone)}>
        <CalendarPlusIcon weight="regular" size={15} />
        Add to calendar
      </button>
      <ExternalLink className={styles.link} href={googleCalendarUrl(event, timeZone)}>
        <GoogleLogoIcon weight="bold" size={13} />
        Google Calendar
      </ExternalLink>
    </div>
  );
}
