'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { searchOrganizers, searchVenuesByName } from '@offmap/db';

import { getBrowserSupabase } from '@/lib/supabase/client';
import type { EditorCohost, EditorVenue, EventEditorInitial } from './event-editor-types';
import { CategoryChips, ImageField } from './organizer-fields';
import styles from './organizer-form.module.css';

type SaveResult = { id: number; ids?: number[]; live: boolean; claimed?: boolean; scheduledFor?: string | null };
type RepeatFreq = '' | 'weekly' | 'biweekly' | 'monthly';

type EventEditorProps = {
  mode: 'create' | 'edit';
  eventId?: number;
  userId: string;
  market: string;
  marketName: string;
  initial: EventEditorInitial;
  /** Organizer has a social/website to fall back on when there's no ticket link. */
  hasFallbackLink: boolean;
};

const CTA_SUGGESTIONS = ['Get tickets', 'RSVP', 'Get on the list', 'Grab tix', 'Learn more'];

export function EventEditor({ mode, eventId, userId, market, marketName, initial, hasFallbackLink }: EventEditorProps) {
  const router = useRouter();
  const [f, setF] = useState(initial);
  const set = <K extends keyof EventEditorInitial>(key: K, value: EventEditorInitial[K]) => setF((prev) => ({ ...prev, [key]: value }));
  const [imagePath, setImagePath] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SaveResult | null>(null);
  const [scheduleDrop, setScheduleDrop] = useState(Boolean(initial.publishLocal));
  const [repeatFreq, setRepeatFreq] = useState<RepeatFreq>('');
  const [repeatCount, setRepeatCount] = useState(4);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!f.venue) {
      setError('Pick a venue or enter an address.');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(mode === 'create' ? '/api/organizer/events' : `/api/organizer/events/${eventId}`, {
        method: mode === 'create' ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: f.title,
          description: f.description,
          eventKind: f.eventKind,
          startLocal: f.startLocal,
          endLocal: f.endLocal || null,
          categories: f.categories,
          subCategories: f.subCategories.split(',').map((s) => s.trim()).filter(Boolean),
          isFree: f.isFree,
          priceText: f.isFree ? null : f.priceText,
          ageRestriction: f.ageRestriction || null,
          ticketUrl: f.ticketUrl || null,
          ctaLabel: f.ctaLabel || null,
          imagePath,
          keepImage: Boolean(f.existingImageUrl) && !imagePath,
          venue: f.venue.id != null ? { id: f.venue.id } : { name: f.venue.name, address: f.venue.address },
          publishLocal: scheduleDrop && f.publishLocal ? f.publishLocal : null,
          repeat: mode === 'create' && repeatFreq ? { freq: repeatFreq, count: repeatCount } : null,
          cohostIds: f.cohosts.map((c) => c.id),
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? 'Could not save.');
      setResult(body);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setSaving(false);
    }
  }

  if (result) {
    return <SavedState mode={mode} result={result} />;
  }

  return (
    <form className={styles.card} onSubmit={submit}>
      <p className={styles.subhead}>The basics</p>
      <label className={styles.field}>
        <span>Event name*</span>
        <input className={styles.input} value={f.title} maxLength={140} onChange={(e) => set('title', e.target.value)} required />
      </label>

      <div className={styles.field}>
        <span>Kind of listing</span>
        <div className={styles.chips}>
          <button type="button" className={styles.chip} aria-pressed={f.eventKind === 'event'} onClick={() => set('eventKind', 'event')}>
            One-time event
          </button>
          <button type="button" className={styles.chip} aria-pressed={f.eventKind === 'exhibition'} onClick={() => set('eventKind', 'exhibition')}>
            Exhibition / multi-day run
          </button>
        </div>
      </div>

      <div className={styles.row}>
        <label className={styles.field}>
          <span>{f.eventKind === 'exhibition' ? 'Opens*' : 'Starts*'}</span>
          <input type="datetime-local" className={styles.input} value={f.startLocal} onChange={(e) => set('startLocal', e.target.value)} required />
        </label>
        <label className={styles.field}>
          <span>{f.eventKind === 'exhibition' ? 'Closes*' : 'Ends'}</span>
          <input
            type="datetime-local"
            className={styles.input}
            value={f.endLocal}
            min={f.startLocal || undefined}
            onChange={(e) => set('endLocal', e.target.value)}
            required={f.eventKind === 'exhibition'}
          />
        </label>
      </div>
      <p className={styles.hint}>Times are {marketName} local time.</p>

      {mode === 'create' ? (
        <div className={styles.row}>
          <label className={styles.field}>
            <span>Repeats</span>
            <select className={styles.input} value={repeatFreq} onChange={(e) => setRepeatFreq(e.target.value as RepeatFreq)}>
              <option value="">Doesn’t repeat</option>
              <option value="weekly">Every week</option>
              <option value="biweekly">Every 2 weeks</option>
              <option value="monthly">Every month (same date)</option>
            </select>
          </label>
          {repeatFreq ? (
            <label className={styles.field}>
              <span>How many times</span>
              <input
                type="number"
                className={styles.input}
                min={2}
                max={12}
                value={repeatCount}
                onChange={(e) => setRepeatCount(Math.min(12, Math.max(2, Number(e.target.value) || 2)))}
              />
            </label>
          ) : null}
        </div>
      ) : null}
      {mode === 'create' && repeatFreq ? (
        <p className={styles.hint} style={{ marginTop: -10 }}>
          Creates {repeatCount} separate listings you can edit or cancel one by one.
        </p>
      ) : null}

      <VenuePicker market={market} value={f.venue} onChange={(v) => set('venue', v)} />

      <div className={styles.field}>
        <span>Categories* (up to 3)</span>
        <CategoryChips value={f.categories} onChange={(c) => set('categories', c)} max={3} />
      </div>
      <label className={styles.field}>
        <span>Tags</span>
        <input
          className={styles.input}
          value={f.subCategories}
          placeholder="e.g. house, techno, rooftop (comma-separated)"
          onChange={(e) => set('subCategories', e.target.value)}
        />
      </label>

      <label className={styles.field}>
        <span>Description</span>
        <textarea
          className={`${styles.input} ${styles.textarea}`}
          value={f.description}
          maxLength={3000}
          placeholder="Lineup, vibe, what to bring, accessibility info…"
          onChange={(e) => set('description', e.target.value)}
        />
      </label>

      <ImageField
        label="Flyer or photo"
        path={imagePath}
        userId={userId}
        variant="flyer"
        folder="organizer-event"
        onChange={(p) => {
          setImagePath(p);
          if (!p) set('existingImageUrl', null);
        }}
      />
      {f.existingImageUrl && !imagePath ? (
        <div className={styles.imagePick}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={f.existingImageUrl} alt="Current image" className={styles.flyerPreview} />
          <button type="button" className={styles.linkButton} onClick={() => set('existingImageUrl', null)}>
            Remove current image
          </button>
        </div>
      ) : null}

      <p className={styles.subhead}>Co-hosts & release</p>
      <CohostPicker value={f.cohosts} onChange={(c) => set('cohosts', c)} />

      <label className={styles.checkbox}>
        <input type="checkbox" checked={scheduleDrop} onChange={(e) => setScheduleDrop(e.target.checked)} />
        <span>
          Schedule it as a <strong>drop</strong> — keep it hidden until a set time. Your followers get notified the moment it
          goes live, and your page shows a countdown until then.
        </span>
      </label>
      {scheduleDrop ? (
        <label className={styles.field}>
          <span>Goes live at ({marketName} time)</span>
          <input
            type="datetime-local"
            className={styles.input}
            value={f.publishLocal}
            max={f.startLocal || undefined}
            onChange={(e) => set('publishLocal', e.target.value)}
            required
          />
        </label>
      ) : null}

      <p className={styles.subhead}>Tickets & entry</p>
      <label className={styles.checkbox}>
        <input type="checkbox" checked={f.isFree} onChange={(e) => set('isFree', e.target.checked)} />
        <span>This event is free</span>
      </label>
      <div className={styles.row}>
        {!f.isFree ? (
          <label className={styles.field}>
            <span>Price</span>
            <input className={styles.input} value={f.priceText} maxLength={60} placeholder="$15 adv / $20 door" onChange={(e) => set('priceText', e.target.value)} />
          </label>
        ) : null}
        <label className={styles.field}>
          <span>Age</span>
          <select className={styles.input} value={f.ageRestriction} onChange={(e) => set('ageRestriction', e.target.value)}>
            <option value="">Not specified</option>
            <option value="All ages">All ages</option>
            <option value="18+">18+</option>
            <option value="21+">21+</option>
          </select>
        </label>
      </div>
      <label className={styles.field}>
        <span>Ticket / RSVP link{hasFallbackLink ? '' : '*'}</span>
        <input
          className={styles.input}
          value={f.ticketUrl}
          inputMode="url"
          placeholder="https://dice.fm/… , partiful.com/… , eventbrite.com/…"
          onChange={(e) => set('ticketUrl', e.target.value)}
          required={!hasFallbackLink}
        />
        {hasFallbackLink ? <p className={styles.hint}>No link? The button will point to your website or socials instead.</p> : null}
      </label>
      <label className={styles.field}>
        <span>Button label</span>
        <input
          className={styles.input}
          value={f.ctaLabel}
          maxLength={24}
          placeholder="Automatic (Buy Tickets / RSVP)"
          list="cta-suggestions"
          onChange={(e) => set('ctaLabel', e.target.value)}
        />
        <datalist id="cta-suggestions">
          {CTA_SUGGESTIONS.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      </label>

      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}

      <div className={styles.actions}>
        <Link href="/account" className={styles.linkButton}>
          Cancel
        </Link>
        <button type="submit" className={styles.primaryButton} disabled={saving}>
          {saving ? 'Saving…' : mode === 'create' ? 'Publish event' : 'Save changes'}
        </button>
      </div>
    </form>
  );
}

function VenuePicker({ market, value, onChange }: { market: string; value: EditorVenue | null; onChange: (v: EditorVenue | null) => void }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<{ id: number; name: string; address: string; neighborhood: string | null }[]>([]);
  const [manual, setManual] = useState(value?.id === null);

  useEffect(() => {
    if (query.trim().length < 2) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setResults([]);
      return;
    }
    const t = window.setTimeout(() => {
      searchVenuesByName(getBrowserSupabase(), query, market).then(setResults).catch(() => setResults([]));
    }, 250);
    return () => window.clearTimeout(t);
  }, [query, market]);

  if (value && value.id !== null) {
    return (
      <div className={styles.field}>
        <span>Venue*</span>
        <div className={styles.selectedVenue}>
          <div>
            {value.name}
            <small>{value.address}</small>
          </div>
          <button type="button" className={styles.linkButton} onClick={() => onChange(null)}>
            Change
          </button>
        </div>
      </div>
    );
  }

  if (manual) {
    const v = value ?? { id: null, name: '', address: '' };
    return (
      <>
        <div className={styles.row}>
          <label className={styles.field}>
            <span>Venue name*</span>
            <input className={styles.input} value={v.name} maxLength={120} onChange={(e) => onChange({ ...v, id: null, name: e.target.value })} required />
          </label>
          <label className={styles.field}>
            <span>Street address*</span>
            <input
              className={styles.input}
              value={v.address}
              maxLength={200}
              placeholder="123 Wythe Ave, Brooklyn, NY"
              onChange={(e) => onChange({ ...v, id: null, address: e.target.value })}
              required
            />
          </label>
        </div>
        <button
          type="button"
          className={styles.linkButton}
          style={{ alignSelf: 'flex-start', marginTop: -8 }}
          onClick={() => {
            setManual(false);
            onChange(null);
          }}
        >
          ← Search existing venues instead
        </button>
      </>
    );
  }

  return (
    <div className={styles.field}>
      <span>Venue*</span>
      <input className={styles.input} value={query} placeholder="Search venues on OFFMAP" onChange={(e) => setQuery(e.target.value)} />
      {results.length > 0 ? (
        <ul className={styles.suggestions}>
          {results.map((r) => (
            <li key={r.id}>
              <button
                type="button"
                className={styles.suggestion}
                onClick={() => {
                  onChange({ id: r.id, name: r.name, address: r.address });
                  setQuery('');
                }}
              >
                {r.name}
                <small>{[r.neighborhood, r.address].filter(Boolean).join(' · ')}</small>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <button
        type="button"
        className={styles.linkButton}
        style={{ alignSelf: 'flex-start' }}
        onClick={() => {
          setManual(true);
          onChange({ id: null, name: query, address: '' });
        }}
      >
        Not listed? Enter a name and address
      </button>
    </div>
  );
}

function CohostPicker({ value, onChange }: { value: EditorCohost[]; onChange: (v: EditorCohost[]) => void }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<EditorCohost[]>([]);

  useEffect(() => {
    if (query.trim().length < 2) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setResults([]);
      return;
    }
    const t = window.setTimeout(() => {
      searchOrganizers(getBrowserSupabase(), query)
        .then((rows) => setResults(rows.map((r) => ({ id: r.id, slug: r.slug, displayName: r.display_name }))))
        .catch(() => setResults([]));
    }, 250);
    return () => window.clearTimeout(t);
  }, [query]);

  const chosen = new Set(value.map((c) => c.id));

  return (
    <div className={styles.field}>
      <span>Co-hosts (other OFFMAP organizers)</span>
      {value.length ? (
        <div className={styles.chips}>
          {value.map((c) => (
            <button
              key={c.id}
              type="button"
              className={styles.chip}
              aria-pressed
              title="Remove"
              onClick={() => onChange(value.filter((x) => x.id !== c.id))}
            >
              {c.displayName}
              {c.status === 'pending' ? ' · invited' : c.status === 'accepted' ? ' · ✓' : ''} ×
            </button>
          ))}
        </div>
      ) : null}
      {value.length < 5 ? (
        <input className={styles.input} value={query} placeholder="Search organizers to invite" onChange={(e) => setQuery(e.target.value)} />
      ) : null}
      {results.filter((r) => !chosen.has(r.id)).length > 0 ? (
        <ul className={styles.suggestions}>
          {results
            .filter((r) => !chosen.has(r.id))
            .map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  className={styles.suggestion}
                  onClick={() => {
                    onChange([...value, r]);
                    setQuery('');
                  }}
                >
                  {r.displayName}
                  <small>/organizer/{r.slug}</small>
                </button>
              </li>
            ))}
        </ul>
      ) : null}
      <p className={styles.hint}>They get an invite and show up on the event (and their page) once they accept.</p>
    </div>
  );
}

function SavedState({ mode, result }: { mode: 'create' | 'edit'; result: SaveResult }) {
  // Captured once: a scheduled time is "in the future" relative to when it was saved.
  const [savedAt] = useState(() => Date.now());
  const scheduled = result.scheduledFor && new Date(result.scheduledFor).getTime() > savedAt;
  const count = result.ids?.length ?? 1;
  const title =
    mode === 'edit'
      ? 'Changes saved'
      : scheduled
        ? 'Drop scheduled ⏳'
        : result.live
          ? count > 1
            ? `${count} events are live 🎉`
            : 'Your event is live 🎉'
          : 'Event saved';

  return (
    <div className={styles.card}>
      <p className={styles.doneTitle}>{title}</p>
      <p className={styles.doneBody}>
        {scheduled
          ? `It goes live ${new Date(result.scheduledFor!).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}. Your page shows a countdown until then, and followers get notified when it drops.`
          : result.claimed
            ? 'We already had this event from another listing — it’s now linked to your organizer account, with your details.'
            : result.live
              ? 'It’s on the map now. Share it with the tracked links below so your dashboard can show which channel brings people in.'
              : 'It isn’t showing on the map yet — usually because it has already ended or the venue address needs a closer look.'}
      </p>
      {result.live || scheduled ? <ShareTools eventId={result.id} /> : null}
      <div className={styles.actions}>
        <Link href="/account" className={styles.linkButton}>
          Back to dashboard
        </Link>
        {result.live ? (
          <Link href={`/event/${result.id}`} className={styles.primaryButton}>
            View event
          </Link>
        ) : null}
      </div>
    </div>
  );
}

/** Tracked share links + story image + printable QR poster for one event. */
export function ShareTools({ eventId }: { eventId: number }) {
  const [copied, setCopied] = useState<string | null>(null);
  const links = [
    { key: 'ig', label: 'Instagram' },
    { key: 'tiktok', label: 'TikTok' },
    { key: 'qr', label: 'Flyer / QR' },
    { key: 'text', label: 'Group chats' },
  ];

  async function copy(key: string) {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/event/${eventId}?ref=${key}`);
      setCopied(key);
      window.setTimeout(() => setCopied((c) => (c === key ? null : c)), 2000);
    } catch {
      setCopied(null);
    }
  }

  return (
    <div className={styles.field}>
      <span>Share & promote</span>
      <div className={styles.chips}>
        {links.map((l) => (
          <button key={l.key} type="button" className={styles.chip} onClick={() => copy(l.key)}>
            {copied === l.key ? 'Copied!' : `Copy link · ${l.label}`}
          </button>
        ))}
      </div>
      <div className={styles.chips}>
        <a className={styles.chip} href={`/event/${eventId}/story`} download={`offmap-story-${eventId}.png`}>
          Download Instagram Story image
        </a>
        <a className={styles.chip} href={`/organizer/events/${eventId}/poster`} target="_blank" rel="noopener">
          Print QR poster
        </a>
      </div>
      <p className={styles.hint}>Each link is tagged, so your dashboard shows which channel people came from.</p>
    </div>
  );
}
