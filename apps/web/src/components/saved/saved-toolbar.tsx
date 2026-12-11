import { CaretDownIcon, MagnifyingGlassIcon, XIcon } from '@phosphor-icons/react/ssr';

import { SegmentedToggle, type SegmentedToggleItem } from '@/components/ui/segmented-toggle';
import { SORT_OPTIONS, type SortKey } from './saved-filters';
import styles from './saved-toolbar.module.css';

type SavedToolbarProps = {
  kindItems: SegmentedToggleItem[];
  kind: string;
  onKindChange: (key: string) => void;
  query: string;
  onQueryChange: (query: string) => void;
  sort: SortKey;
  onSortChange: (sort: SortKey) => void;
  neighborhoods: { name: string; count: number }[];
  hood: string | null;
  onHoodChange: (hood: string | null) => void;
};

const MAX_CHIPS = 12;

export function SavedToolbar({
  kindItems,
  kind,
  onKindChange,
  query,
  onQueryChange,
  sort,
  onSortChange,
  neighborhoods,
  hood,
  onHoodChange,
}: SavedToolbarProps) {
  const chips = neighborhoods.slice(0, MAX_CHIPS);
  // Keep a chosen neighborhood visible even if it falls outside the top N.
  if (hood && !chips.some((c) => c.name === hood)) {
    const chosen = neighborhoods.find((c) => c.name === hood);
    if (chosen) chips.push(chosen);
  }

  return (
    <div className={styles.toolbar}>
      <div className={styles.row}>
        <SegmentedToggle items={kindItems} activeKey={kind} onChange={onKindChange} size="sm" aria-label="Filter by kind" />
        <div className={styles.tools}>
          <label className={styles.search}>
            <MagnifyingGlassIcon weight="bold" size={15} aria-hidden />
            <input
              type="search"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder="Search your saves"
              aria-label="Search your saves"
            />
            {query ? (
              <button type="button" className={styles.clear} onClick={() => onQueryChange('')} aria-label="Clear search">
                <XIcon weight="bold" size={12} />
              </button>
            ) : null}
          </label>
          <label className={styles.sort}>
            <span className={styles.srOnly}>Sort</span>
            <select value={sort} onChange={(e) => onSortChange(e.target.value as SortKey)}>
              {SORT_OPTIONS.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.label}
                </option>
              ))}
            </select>
            <CaretDownIcon weight="bold" size={12} aria-hidden />
          </label>
        </div>
      </div>

      {chips.length > 1 ? (
        <div className={styles.chips} role="group" aria-label="Filter by neighborhood">
          <button
            type="button"
            className={`${styles.chip} ${hood == null ? styles.chipActive : ''}`}
            aria-pressed={hood == null}
            onClick={() => onHoodChange(null)}
          >
            All over
          </button>
          {chips.map((chip) => (
            <button
              key={chip.name}
              type="button"
              className={`${styles.chip} ${hood === chip.name ? styles.chipActive : ''}`}
              aria-pressed={hood === chip.name}
              onClick={() => onHoodChange(hood === chip.name ? null : chip.name)}
            >
              {chip.name}
              <span className={styles.chipCount}>{chip.count}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
