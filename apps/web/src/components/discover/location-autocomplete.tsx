'use client';

import { venuePrimaryCategory } from '@offmap/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { MagnifyingGlassIcon, MapPinIcon } from '@phosphor-icons/react/ssr';

import type { VenueRow } from '@offmap/db';

import { geocodeForward, type GeocodeSuggestion } from '@/lib/geocoding';
import { useMarketConfig } from '@/lib/market-context';
import { matchesTokens, tokenize } from '@/lib/text-search';
import { CategoryIcon } from '@/lib/icons';
import styles from './location-autocomplete.module.css';

const DEBOUNCE_MS = 350;
// Capped well below the combined list's own 8-result cap — local matches
// are shown first (this app's own venues are the most relevant/precise
// results it can offer), so remote results fill in whatever's left.
const MAX_LOCAL_RESULTS = 4;
const MAX_COMBINED_RESULTS = 8;

type RemoteStatus = 'idle' | 'loading' | 'done' | 'error';

type LocationAutocompleteProps = {
  placeholder: string;
  'aria-label': string;
  onSelect: (point: GeocodeSuggestion | null) => void;
  /** This app's own venues, searched instantly (no network) so a colloquial
   * or partial name — "met museum", "whitney" — resolves to the exact venue
   * this site already knows about, not just whatever Mapbox's generic POI
   * index happens to contain. Pass the full unfiltered list, independent of
   * whatever category/search filters the map itself currently has active. */
  venues: VenueRow[];
  /** A selection resolved outside of typing — e.g. reverse-geocoded from a
   * map click — to populate this field with. Applied whenever a new object
   * is passed (each pick produces a fresh one, so effect identity is enough
   * of a trigger; there's no need for a separate "did this change" flag). */
  externalSelection?: GeocodeSuggestion | null;
  /** Empty the field again after a pick — for an "add another" input. */
  clearOnSelect?: boolean;
  /** Render suggestions in the normal flow instead of as a floating
   * dropdown — inside a scrolling sheet a floating list gets clipped. */
  inlineSuggestions?: boolean;
  onFocus?: () => void;
  onBlur?: () => void;
};

function localVenueMatches(query: string, venues: VenueRow[]): GeocodeSuggestion[] {
  const tokens = tokenize(query);
  if (tokens.length === 0) return [];
  const q = query.trim().toLowerCase();
  const matches = venues.filter(
    (v) => v.latitude != null && v.longitude != null && matchesTokens(`${v.name} ${v.neighborhood ?? ''}`, tokens)
  );
  // Prefix matches on the venue's own name ("Whitney" -> "Whitney Museum…")
  // read as more relevant than a match that only landed via the
  // neighborhood half of the search text, so they float to the top.
  matches.sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)));
  return matches.slice(0, MAX_LOCAL_RESULTS).map((v) => ({
    id: `venue-${v.id}`,
    label: v.name,
    sublabel: v.neighborhood ?? undefined,
    lat: v.latitude as number,
    lng: v.longitude as number,
    categoryId: venuePrimaryCategory(v)?.id ?? v.categories[0],
  }));
}

export function LocationAutocomplete({
  placeholder,
  onSelect,
  venues,
  externalSelection,
  clearOnSelect = false,
  inlineSuggestions = false,
  onFocus,
  onBlur,
  ...rest
}: LocationAutocompleteProps) {
  const marketConfig = useMarketConfig();
  const [value, setValue] = useState('');
  const [remoteSuggestions, setRemoteSuggestions] = useState<GeocodeSuggestion[]>([]);
  const [remoteStatus, setRemoteStatus] = useState<RemoteStatus>('idle');
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  // Set to the picked suggestion's own label on selection — selecting fills
  // the input with that full label, which would otherwise re-trigger this
  // same debounced search a moment later and reopen the dropdown right
  // after the user just closed it. Skipped only for that one exact value;
  // any further edit changes `query` away from it, so the search resumes
  // normally without needing to be reset anywhere.
  const justSelectedLabelRef = useRef<string | null>(null);

  const localSuggestions = useMemo(() => localVenueMatches(value, venues), [value, venues]);

  // Local matches first (this app's own data, instant and precise), then
  // whatever Mapbox found that isn't just a duplicate of one of those —
  // skipped by simple substring containment rather than a distance check,
  // since a venue and its own Mapbox POI entry almost always share a name.
  const combinedSuggestions = useMemo(() => {
    const localLabels = localSuggestions.map((s) => s.label.toLowerCase());
    const dedupedRemote = remoteSuggestions.filter(
      (r) => !localLabels.some((label) => r.label.toLowerCase().includes(label))
    );
    return [...localSuggestions, ...dedupedRemote].slice(0, MAX_COMBINED_RESULTS);
  }, [localSuggestions, remoteSuggestions]);

  useEffect(() => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    const query = value.trim();
    // Clearing on an empty query is handled by handleChange directly (it's
    // a response to the keystroke that caused this, not something an
    // effect needs to synchronize) — this just skips scheduling a search.
    if (!query || query === justSelectedLabelRef.current) return;
    let cancelled = false;
    timeoutRef.current = setTimeout(async () => {
      setRemoteStatus('loading');
      try {
        const results = await geocodeForward(query, marketConfig);
        if (cancelled) return;
        setRemoteSuggestions(results);
        setRemoteStatus('done');
        setHighlighted(0);
      } catch (err) {
        console.error('geocodeForward failed', err);
        if (!cancelled) setRemoteStatus('error');
      }
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  // Genuinely external data arriving asynchronously (a map click resolved
  // elsewhere), not a prop derivable from this render — synchronizing it
  // into local state, including notifying the parent via onSelect, is
  // exactly what an effect is for, unlike a plain "reset on prop change"
  // that render-time state adjustment could otherwise handle without one.
  useEffect(() => {
    if (!externalSelection) return;
    justSelectedLabelRef.current = externalSelection.label;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setValue(externalSelection.label);
    setRemoteSuggestions([]);
    setOpen(false);
    onSelect(externalSelection);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalSelection]);

  // Dismiss the suggestion dropdown on a click outside it, same convention
  // map-view.tsx's hover-preview card already uses.
  useEffect(() => {
    if (!open) return;
    function handlePointerDown(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [open]);

  function selectSuggestion(s: GeocodeSuggestion) {
    justSelectedLabelRef.current = clearOnSelect ? null : s.label;
    setValue(clearOnSelect ? '' : s.label);
    setRemoteSuggestions([]);
    setRemoteStatus('idle');
    setOpen(false);
    onSelect(s);
  }

  function handleChange(next: string) {
    setValue(next);
    // The previously committed point no longer matches the now-edited text.
    onSelect(null);
    if (next.trim()) {
      setOpen(true);
    } else {
      setOpen(false);
      setRemoteSuggestions([]);
      setRemoteStatus('idle');
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open || combinedSuggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlighted((h) => Math.min(h + 1, combinedSuggestions.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlighted((h) => Math.max(h - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const s = combinedSuggestions[highlighted];
      if (s) selectSuggestion(s);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  }

  const showList = open && combinedSuggestions.length > 0;
  const showEmpty = open && !showList && value.trim() !== '' && remoteStatus === 'done';
  const showError = open && !showList && value.trim() !== '' && remoteStatus === 'error';

  return (
    <div className={`${styles.wrap} ${inlineSuggestions ? styles.inline : ''}`} ref={containerRef}>
      <div className={styles.inputRow}>
        <MagnifyingGlassIcon weight="regular" size={15} />
        <input
          value={value}
          onChange={(e) => handleChange(e.target.value)}
          onFocus={() => {
            if (combinedSuggestions.length > 0) setOpen(true);
            onFocus?.();
          }}
          onBlur={onBlur}
          enterKeyHint="search"
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          aria-label={rest['aria-label']}
          autoComplete="off"
        />
      </div>
      {showList ? (
        <ul className={styles.suggestions} role="listbox">
          {combinedSuggestions.map((s, i) => (
            <li key={s.id}>
              <button
                type="button"
                className={`${styles.suggestion} ${i === highlighted ? styles.suggestionActive : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => selectSuggestion(s)}
                role="option"
                aria-selected={i === highlighted}
              >
                {s.categoryId ? (
                  <CategoryIcon category={s.categoryId} size={14} weight="regular" />
                ) : (
                  <MapPinIcon weight="regular" size={14} />
                )}
                <span className={styles.suggestionText}>
                  <span className={styles.suggestionLabel}>{s.label}</span>
                  {s.sublabel ? <span className={styles.suggestionSublabel}>{s.sublabel}</span> : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {showEmpty ? <div className={styles.statusMsg}>No matches for &ldquo;{value}&rdquo;</div> : null}
      {showError ? <div className={styles.statusMsg}>Search unavailable — try again</div> : null}
    </div>
  );
}
