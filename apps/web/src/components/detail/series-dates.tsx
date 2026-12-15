import Link from 'next/link';
import { RepeatIcon } from '@phosphor-icons/react/ssr';

import type { SeriesOccurrence } from '@offmap/db';
import { formatSeriesSummary, type EventSeries } from '@offmap/shared';

import styles from './series-dates.module.css';

const NY = 'America/New_York';
const dayFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: NY });
const dateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: NY });

type SeriesDatesProps = {
  currentId: number;
  series: EventSeries;
  occurrences: SeriesOccurrence[];
};

// The other dates of a repeating listing, which lists show only once (see
// collapseSeries in @offmap/shared). Each chip opens that date's own page,
// so saving / "going" stays per date.
export function SeriesDates({ currentId, series, occurrences }: SeriesDatesProps) {
  if (occurrences.length < 2) return null;
  const summary = formatSeriesSummary(series);
  return (
    <section className={styles.wrap} aria-label="More dates">
      <div className={styles.head}>
        <RepeatIcon weight="bold" size={13} aria-hidden />
        <span className={styles.label}>More dates</span>
        {summary ? <span className={styles.summary}>{summary}</span> : null}
      </div>
      <div className={styles.chips}>
        {occurrences.map((o) => {
          const start = new Date(o.start_time);
          const current = o.id === currentId;
          return (
            <Link
              key={o.id}
              href={`/event/${o.id}`}
              className={current ? `${styles.chip} ${styles.current}` : styles.chip}
              aria-current={current ? 'page' : undefined}
            >
              <span className={styles.weekday}>{dayFmt.format(start)}</span>
              <span className={styles.date}>{dateFmt.format(start)}</span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
