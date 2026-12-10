'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowDownRightIcon,
  ArrowUpRightIcon,
  CheckCircleIcon,
  CircleIcon,
  CopyIcon,
  LightningIcon,
  PencilSimpleIcon,
  PlusIcon,
  PushPinIcon,
  RepeatIcon,
  ShareNetworkIcon,
} from '@phosphor-icons/react/ssr';
import {
  getMyCohostInvites,
  getOrganizerDailyStats,
  getOrganizerEventStats,
  getOrganizerRefStats,
  respondToCohostInvite,
  setPinnedEvent,
  type CohostInviteRow,
  type OrganizerRefStatsRow,
  type OrganizerDailyStatsRow,
  type OrganizerEventStatsRow,
  type OrganizerRow,
} from '@offmap/db';
import { getMarket, organizerSocialLinks } from '@offmap/shared';

import { SegmentedToggle } from '@/components/ui/segmented-toggle';
import { getBrowserSupabase } from '@/lib/supabase/client';
import { ShareTools } from './event-editor';
import { TrendChart } from './trend-chart';
import styles from './organizer-dashboard.module.css';

type RangeKey = '7d' | '30d' | '90d' | 'all';
type Metric = 'views' | 'link_clicks' | 'going' | 'saves';
type Tab = 'upcoming' | 'past' | 'canceled';

const RANGE_ITEMS = [
  { key: '7d', label: '7 days' },
  { key: '30d', label: '30 days' },
  { key: '90d', label: '90 days' },
  { key: 'all', label: 'All time' },
];
const RANGE_DAYS: Record<RangeKey, number | null> = { '7d': 7, '30d': 30, '90d': 90, all: null };
// "All time" still needs a finite window for the daily chart.
const ALL_TIME_CHART_DAYS = 180;

const METRIC_ITEMS = [
  { key: 'views', label: 'Views' },
  { key: 'link_clicks', label: 'Link clicks' },
  { key: 'going', label: 'Going' },
  { key: 'saves', label: 'Saves' },
];

const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const PERCENT = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });

const REF_LABELS: Record<string, string> = {
  direct: 'OFFMAP (map, search, direct)',
  ig: 'Instagram',
  tiktok: 'TikTok',
  qr: 'Flyer / QR code',
  text: 'Group chats',
  app: 'OFFMAP app',
};

type Totals = { views: number; linkClicks: number; going: number; saves: number; socialClicks: number };

function sum(rows: OrganizerEventStatsRow[]): Totals {
  return rows.reduce(
    (t, r) => ({
      views: t.views + Number(r.views),
      linkClicks: t.linkClicks + Number(r.link_clicks),
      going: t.going + Number(r.going),
      saves: t.saves + Number(r.saves),
      socialClicks: t.socialClicks + Number(r.social_clicks),
    }),
    { views: 0, linkClicks: 0, going: 0, saves: 0, socialClicks: 0 }
  );
}

function ymd(d: Date, timeZone: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

function eventTab(row: OrganizerEventStatsRow): Tab {
  if (row.review_status === 'rejected') return 'canceled';
  const ends = new Date(row.end_time ?? row.start_time).getTime();
  return row.review_status === 'expired' || ends < Date.now() ? 'past' : 'upcoming';
}

type OrganizerDashboardProps = { organizer: OrganizerRow };

// The organizer's view of /account: KPI tiles, one trend chart, and their
// events with per-event numbers. Everything comes from two security-definer
// RPCs scoped to auth.uid(), and the range filter scopes all of it.
export function OrganizerDashboard({ organizer }: OrganizerDashboardProps) {
  const timeZone = getMarket(organizer.market)?.timezone ?? 'America/New_York';
  const [range, setRange] = useState<RangeKey>('30d');
  const [metric, setMetric] = useState<Metric>('views');
  const [tab, setTab] = useState<Tab>('upcoming');
  const [current, setCurrent] = useState<OrganizerEventStatsRow[] | null>(null);
  const [previous, setPrevious] = useState<OrganizerEventStatsRow[] | null>(null);
  const [daily, setDaily] = useState<OrganizerDailyStatsRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [refs, setRefs] = useState<OrganizerRefStatsRow[]>([]);
  const [invites, setInvites] = useState<CohostInviteRow[]>([]);
  const [pinnedId, setPinnedId] = useState<number | null>(organizer.pinned_event_id);
  const [shareFor, setShareFor] = useState<number | null>(null);
  const [nowMs] = useState(() => Date.now());

  useEffect(() => {
    getMyCohostInvites(getBrowserSupabase())
      .then(setInvites)
      .catch(() => setInvites([]));
  }, []);

  async function respond(eventId: number, status: 'accepted' | 'declined') {
    try {
      await respondToCohostInvite(getBrowserSupabase(), { eventId, organizerId: organizer.id, status });
      setInvites((list) => list.map((i) => (i.event_id === eventId ? { ...i, status } : i)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not respond.');
    }
  }

  async function togglePin(eventId: number) {
    const next = pinnedId === eventId ? null : eventId;
    try {
      await setPinnedEvent(getBrowserSupabase(), organizer.id, next);
      setPinnedId(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not pin.');
    }
  }

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const supabase = getBrowserSupabase();
    const days = RANGE_DAYS[range];
    const now = new Date();
    const from = days ? new Date(now.getTime() - days * 86400000) : null;
    const prevFrom = days ? new Date(now.getTime() - 2 * days * 86400000) : null;
    const chartFrom = new Date(now.getTime() - ((days ?? ALL_TIME_CHART_DAYS) - 1) * 86400000);
    try {
      const [cur, prev, series, refRows] = await Promise.all([
        getOrganizerEventStats(supabase, { from: from?.toISOString() ?? null }),
        days ? getOrganizerEventStats(supabase, { from: prevFrom!.toISOString(), to: from!.toISOString() }) : Promise.resolve(null),
        getOrganizerDailyStats(supabase, { from: ymd(chartFrom, timeZone), to: ymd(now, timeZone) }),
        getOrganizerRefStats(supabase, { from: from?.toISOString() ?? null }),
      ]);
      setRefs(refRows);
      setCurrent(cur);
      setPrevious(prev);
      setDaily(series);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load your stats.');
    } finally {
      setLoading(false);
    }
  }, [range, timeZone]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const totals = useMemo(() => (current ? sum(current) : null), [current]);
  const prevTotals = useMemo(() => (previous ? sum(previous) : null), [previous]);

  const rowsByTab = useMemo(() => {
    const out: Record<Tab, OrganizerEventStatsRow[]> = { upcoming: [], past: [], canceled: [] };
    for (const r of current ?? []) out[eventTab(r)].push(r);
    out.upcoming.sort((a, b) => a.start_time.localeCompare(b.start_time));
    return out;
  }, [current]);

  const points = useMemo(
    () => daily.map((d) => ({ day: d.day, value: Number(d[metric]) })),
    [daily, metric]
  );

  async function setCanceled(id: number, cancel: boolean) {
    if (cancel && !window.confirm('Cancel this event? It will be removed from the map. You can restore it later.')) return;
    setBusyId(id);
    try {
      const res = await fetch(`/api/organizer/events/${id}${cancel ? '' : '?restore=1'}`, { method: 'DELETE' });
      if (!res.ok) throw new Error((await res.json()).error ?? 'Failed');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update the event.');
    } finally {
      setBusyId(null);
    }
  }

  const checklist = [
    { done: Boolean(organizer.avatar_path), label: 'Add a profile picture or logo' },
    { done: Boolean(organizer.bio), label: 'Write a short bio' },
    { done: organizerSocialLinks(organizer).length >= 2, label: 'Link at least two socials' },
    { done: Boolean(organizer.banner_path), label: 'Add a banner image' },
    { done: Boolean(organizer.accent_color), label: 'Pick your page color' },
  ];
  const checklistLeft = checklist.filter((c) => !c.done).length;
  const hasEvents = (current?.length ?? 0) > 0;

  return (
    <section className={styles.dashboard} aria-labelledby="organizer-dashboard-title">
      <div className={styles.head}>
        <div>
          <span className={styles.eyebrow}>Organizer dashboard</span>
          <h2 className={styles.title} id="organizer-dashboard-title">
            How your events are doing
          </h2>
          <p className={styles.followers} data-tour="org-followers">
            {organizer.follower_count.toLocaleString()} {organizer.follower_count === 1 ? 'follower' : 'followers'} get notified
            when you post
          </p>
        </div>
        <div className={styles.headActions}>
          <Link href="/organizer/profile" className={styles.secondaryButton} data-tour="org-edit-profile">
            Edit profile
          </Link>
          <Link href="/organizer/events/new" className={styles.primaryButton} data-tour="org-new-event">
            <PlusIcon weight="bold" size={14} />
            Post an event
          </Link>
        </div>
      </div>

      <div className={styles.filterRow}>
        <SegmentedToggle items={RANGE_ITEMS} activeKey={range} onChange={(k) => setRange(k as RangeKey)} size="sm" aria-label="Date range" />
      </div>

      {invites.some((i) => i.status === 'pending') ? (
        <div className={styles.panel} id="cohost-invites">
          <div className={styles.panelHead}>
            <h3 className={styles.panelTitle}>Co-host invites</h3>
          </div>
          <ul className={styles.inviteList}>
            {invites
              .filter((i) => i.status === 'pending')
              .map((i) => (
                <li key={i.event_id} className={styles.invite}>
                  <span>
                    <Link href={`/organizer/${i.host_slug}`} className={styles.eventTitle}>
                      {i.host_name}
                    </Link>{' '}
                    invited you to co-host <strong>{i.title}</strong>
                    <span className={styles.eventMeta}>
                      {' '}
                      · {new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone }).format(new Date(i.start_time))}
                    </span>
                  </span>
                  <span className={styles.rowActions}>
                    <button type="button" className={styles.primaryButton} onClick={() => respond(i.event_id, 'accepted')}>
                      Accept
                    </button>
                    <button type="button" className={styles.textAction} onClick={() => respond(i.event_id, 'declined')}>
                      Decline
                    </button>
                  </span>
                </li>
              ))}
          </ul>
          <p className={styles.footnote}>Accepted events show on your page and list you as a co-host.</p>
        </div>
      ) : null}

      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}

      <div className={`${styles.kpis} ${loading && current ? styles.stale : ''}`}>
        <StatTile label="Views" value={totals?.views} prev={prevTotals?.views} range={range} />
        <StatTile label="Link clicks" value={totals?.linkClicks} prev={prevTotals?.linkClicks} range={range} />
        <StatTile
          label="Click-through"
          value={totals ? (totals.views ? totals.linkClicks / totals.views : 0) : undefined}
          prev={prevTotals ? (prevTotals.views ? prevTotals.linkClicks / prevTotals.views : 0) : undefined}
          range={range}
          percent
        />
        <StatTile label="New “going”" value={totals?.going} prev={prevTotals?.going} range={range} />
        <StatTile label="Saves" value={totals?.saves} prev={prevTotals?.saves} range={range} />
      </div>

      <div className={styles.panel} data-tour="org-stats">
        <div className={styles.panelHead}>
          <h3 className={styles.panelTitle}>
            Daily {METRIC_ITEMS.find((m) => m.key === metric)?.label.toLowerCase()}
            {range === 'all' ? <span className={styles.panelNote}> · last {ALL_TIME_CHART_DAYS} days</span> : null}
          </h3>
          <SegmentedToggle items={METRIC_ITEMS} activeKey={metric} onChange={(k) => setMetric(k as Metric)} size="sm" aria-label="Chart metric" />
        </div>
        {current === null && loading ? (
          <p className={styles.muted}>Loading…</p>
        ) : (
          <TrendChart label={METRIC_ITEMS.find((m) => m.key === metric)!.label} points={points} stale={loading} />
        )}
      </div>

      <TrafficSources refs={refs} stale={loading} />

      <div className={styles.panel} data-tour="org-events">
        <div className={styles.panelHead}>
          <h3 className={styles.panelTitle}>Your events</h3>
          <SegmentedToggle
            items={[
              { key: 'upcoming', label: `Upcoming · ${rowsByTab.upcoming.length}` },
              { key: 'past', label: `Past · ${rowsByTab.past.length}` },
              { key: 'canceled', label: `Canceled · ${rowsByTab.canceled.length}` },
            ]}
            activeKey={tab}
            onChange={(k) => setTab(k as Tab)}
            size="sm"
            aria-label="Event status"
          />
        </div>

        {!hasEvents && !loading ? (
          <div className={styles.empty}>
            <p className={styles.emptyTitle}>Post your first event</p>
            <p className={styles.muted}>
              It goes live on the map right away, with your socials attached. Views, clicks and “going” show up here.
            </p>
            <Link href="/organizer/events/new" className={styles.primaryButton}>
              <PlusIcon weight="bold" size={14} />
              Post an event
            </Link>
          </div>
        ) : rowsByTab[tab].length === 0 ? (
          <p className={styles.muted}>No {tab} events.</p>
        ) : (
          <div className={`${styles.tableWrap} ${loading ? styles.stale : ''}`}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">Event</th>
                  <th scope="col" className={styles.num}>Views</th>
                  <th scope="col" className={styles.num}>Clicks</th>
                  <th scope="col" className={styles.num} title="Total currently going">Going</th>
                  <th scope="col" className={styles.num}>Saves</th>
                  <th scope="col" className={styles.num}>Rating</th>
                  <th scope="col"><span className={styles.srOnly}>Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {rowsByTab[tab].map((r) => (
                  <Fragment key={r.event_id}>
                  <tr>
                    <td>
                      <div className={styles.eventCell}>
                        {r.can_display ? (
                          <Link href={`/event/${r.event_id}`} className={styles.eventTitle}>
                            {r.title}
                          </Link>
                        ) : (
                          <span className={styles.eventTitle}>{r.title}</span>
                        )}
                        <span className={styles.eventMeta}>
                          {new Intl.DateTimeFormat('en-US', {
                            weekday: 'short',
                            month: 'short',
                            day: 'numeric',
                            hour: 'numeric',
                            minute: '2-digit',
                            timeZone,
                          }).format(new Date(r.start_time))}{' '}
                          · {r.venue_name}
                          {r.publish_at && new Date(r.publish_at).getTime() > nowMs ? (
                            <em className={styles.badge}>
                              {' '}
                              · <LightningIcon size={11} weight="fill" /> drops{' '}
                              {new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone }).format(new Date(r.publish_at))}
                            </em>
                          ) : tab === 'upcoming' && !r.can_display ? (
                            <em className={styles.hidden}> · not on the map yet</em>
                          ) : null}
                          {r.series_id ? (
                            <em className={styles.badge}>
                              {' '}
                              · <RepeatIcon size={11} weight="bold" /> series
                            </em>
                          ) : null}
                          {pinnedId === r.event_id ? <em className={styles.badge}> · pinned</em> : null}
                        </span>
                      </div>
                    </td>
                    <td className={styles.num}>{Number(r.views).toLocaleString()}</td>
                    <td className={styles.num}>{Number(r.link_clicks).toLocaleString()}</td>
                    <td className={styles.num}>{Number(r.going_total).toLocaleString()}</td>
                    <td className={styles.num}>{Number(r.saves).toLocaleString()}</td>
                    <td className={styles.num}>{r.rating_count ? `${r.rating_avg?.toFixed(1)} (${r.rating_count})` : '—'}</td>
                    <td>
                      <div className={styles.rowActions}>
                        {tab === 'upcoming' ? (
                          <>
                            <button
                              type="button"
                              className={`${styles.iconAction} ${shareFor === r.event_id ? styles.iconActive : ''}`}
                              aria-label={`Share ${r.title}`}
                              aria-expanded={shareFor === r.event_id}
                              title="Share & promote"
                              onClick={() => setShareFor(shareFor === r.event_id ? null : r.event_id)}
                            >
                              <ShareNetworkIcon size={15} />
                            </button>
                            <button
                              type="button"
                              className={`${styles.iconAction} ${pinnedId === r.event_id ? styles.iconActive : ''}`}
                              aria-label={pinnedId === r.event_id ? `Unpin ${r.title}` : `Pin ${r.title} to your page`}
                              aria-pressed={pinnedId === r.event_id}
                              title={pinnedId === r.event_id ? 'Unpin from your page' : 'Pin to top of your page'}
                              onClick={() => togglePin(r.event_id)}
                            >
                              <PushPinIcon size={15} weight={pinnedId === r.event_id ? 'fill' : 'regular'} />
                            </button>
                          </>
                        ) : null}
                        <Link href={`/organizer/events/${r.event_id}/edit`} className={styles.iconAction} aria-label={`Edit ${r.title}`} title="Edit">
                          <PencilSimpleIcon size={15} />
                        </Link>
                        <Link href={`/organizer/events/new?from=${r.event_id}`} className={styles.iconAction} aria-label={`Duplicate ${r.title}`} title="Duplicate">
                          <CopyIcon size={15} />
                        </Link>
                        {tab === 'canceled' ? (
                          <button type="button" className={styles.textAction} disabled={busyId === r.event_id} onClick={() => setCanceled(r.event_id, false)}>
                            Restore
                          </button>
                        ) : tab === 'upcoming' ? (
                          <button type="button" className={styles.textAction} disabled={busyId === r.event_id} onClick={() => setCanceled(r.event_id, true)}>
                            Cancel
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                  {shareFor === r.event_id ? (
                    <tr className={styles.shareRow}>
                      <td colSpan={7}>
                        <ShareTools eventId={r.event_id} />
                      </td>
                    </tr>
                  ) : null}
                  </Fragment>
                ))}
              </tbody>
            </table>
            <p className={styles.footnote}>Views, clicks and saves are for the selected range; Going is the current total.</p>
          </div>
        )}
      </div>

      {checklistLeft > 0 ? (
        <div className={styles.panel}>
          <div className={styles.panelHead}>
            <h3 className={styles.panelTitle}>Make your page pop · {checklist.length - checklistLeft}/{checklist.length}</h3>
            <Link href="/organizer/profile" className={styles.secondaryButton}>
              Edit profile
            </Link>
          </div>
          <ul className={styles.checklist}>
            {checklist.map((c) => (
              <li key={c.label} className={c.done ? styles.checkDone : undefined}>
                {c.done ? <CheckCircleIcon weight="fill" size={16} /> : <CircleIcon size={16} />}
                {c.label}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function StatTile({
  label,
  value,
  prev,
  range,
  percent = false,
}: {
  label: string;
  value: number | undefined;
  prev: number | undefined;
  range: RangeKey;
  percent?: boolean;
}) {
  const fmt = (v: number) => (percent ? PERCENT.format(v) : COMPACT.format(v));
  let delta: React.ReactNode = null;
  if (value != null && prev != null && range !== 'all') {
    const diff = value - prev;
    const up = diff > 0;
    const text =
      diff === 0
        ? 'No change'
        : percent
          ? `${up ? '+' : '−'}${(Math.abs(diff) * 100).toFixed(1)} pts`
          : prev === 0
            ? `${up ? '+' : '−'}${COMPACT.format(Math.abs(diff))}`
            : `${up ? '+' : '−'}${Math.round((Math.abs(diff) / prev) * 100)}%`;
    delta = (
      <span className={`${styles.delta} ${diff === 0 ? '' : up ? styles.deltaUp : styles.deltaDown}`}>
        {diff === 0 ? null : up ? <ArrowUpRightIcon size={12} weight="bold" /> : <ArrowDownRightIcon size={12} weight="bold" />}
        {text} <span className={styles.deltaPeriod}>vs previous {RANGE_DAYS[range]} days</span>
      </span>
    );
  }
  return (
    <div className={styles.tile}>
      <span className={styles.tileLabel}>{label}</span>
      <span className={styles.tileValue}>{value == null ? '—' : fmt(value)}</span>
      {delta}
    </div>
  );
}

// Ranked horizontal bars, one hue (magnitude, not identity), largest first,
// value printed at the bar end — no tooltip needed, so nothing is hover-only.
function TrafficSources({ refs, stale }: { refs: OrganizerRefStatsRow[]; stale: boolean }) {
  const total = refs.reduce((t, r) => t + r.views, 0);
  const max = Math.max(1, ...refs.map((r) => r.views));
  return (
    <div className={`${styles.panel} ${stale ? styles.stale : ''}`}>
      <div className={styles.panelHead}>
        <h3 className={styles.panelTitle}>Where people come from</h3>
        <span className={styles.panelNote}>views · link clicks</span>
      </div>
      {refs.length === 0 ? (
        <p className={styles.muted}>
          No views yet in this range. Use the tracked links under <strong>Share</strong> on each event so you can see which
          channel works best.
        </p>
      ) : (
        <ul className={styles.refList}>
          {refs.map((r) => (
            <li key={r.ref} className={styles.refRow}>
              <span className={styles.refName}>{REF_LABELS[r.ref] ?? r.ref}</span>
              <span className={styles.refTrack} aria-hidden="true">
                <span className={styles.refBar} style={{ width: `${Math.max(2, (r.views / max) * 100)}%` }} />
              </span>
              <span className={styles.refValue}>
                {r.views.toLocaleString()}
                <span className={styles.refSub}>
                  {' '}
                  · {r.link_clicks.toLocaleString()} {r.link_clicks === 1 ? 'click' : 'clicks'} · {PERCENT.format(total ? r.views / total : 0)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
