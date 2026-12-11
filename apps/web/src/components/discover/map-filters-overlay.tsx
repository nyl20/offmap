'use client';

import { CaretLeftIcon, HeartIcon, MagnifyingGlassIcon, XIcon } from '@phosphor-icons/react/ssr';

import { CATEGORIES, type CategoryMeta, type OffmapCategory } from '@offmap/shared';

import { SegmentedToggle } from '@/components/ui/segmented-toggle';
import { WhenPill } from '@/components/when/when-pill';
import { useSortedByCategoryOrder } from '@/lib/category-order';
import { CategoryIcon } from '@/lib/icons';
import { useMediaQuery } from '@/lib/use-media-query';
import styles from './map-filters-overlay.module.css';

const getCategoryId = (cat: CategoryMeta) => cat.id;

export type DiscoverKindFilter = 'featured' | 'saves' | 'all' | 'events' | 'places';

const KIND_ITEMS = [
  { key: 'featured', label: 'Featured' },
  { key: 'saves', label: 'Saves' },
  { key: 'all', label: 'All' },
  { key: 'events', label: 'Events' },
  { key: 'places', label: 'Places' },
];

// Phones: the row is already tight, so "Saves" shrinks to a heart.
const PHONE_KIND_ITEMS = KIND_ITEMS.map((item) =>
  item.key === 'saves' ? { ...item, icon: <HeartIcon weight="bold" size={15} /> } : item
);

type MapFiltersOverlayProps = {
  searchTerm: string;
  onSearchChange: (term: string) => void;
  kindFilter: DiscoverKindFilter;
  onKindChange: (kind: DiscoverKindFilter) => void;
  activeCategory: OffmapCategory | null;
  onCategoryChange: (category: OffmapCategory | null) => void;
  subcategories: string[];
  activeSubcategory: string | null;
  onSubcategoryChange: (sub: string | null) => void;
};

export function MapFiltersOverlay({
  searchTerm,
  onSearchChange,
  kindFilter,
  onKindChange,
  activeCategory,
  onCategoryChange,
  subcategories,
  activeSubcategory,
  onSubcategoryChange,
}: MapFiltersOverlayProps) {
  const activeCategoryMeta = CATEGORIES.find((c) => c.id === activeCategory);
  const orderedCategories = useSortedByCategoryOrder(CATEGORIES, getCategoryId);
  // On phones the search field shares its row with the five-way kind
  // toggle and is only ~100px wide, so the hint shrinks to one word there.
  const isPhone = useMediaQuery('(max-width: 640px)');

  return (
    <div className={styles.overlay} data-tour="map-filters" data-map-obstruction>
      <div className={styles.topRow}>
        <div className={styles.search}>
          <MagnifyingGlassIcon weight="regular" size={15} />
          <input
            value={searchTerm}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={isPhone ? 'Search' : 'Search events, venues, neighborhoods'}
            aria-label="Filter map"
          />
          {searchTerm ? (
            <button
              type="button"
              className={styles.clear}
              onClick={() => onSearchChange('')}
              aria-label="Clear search"
            >
              <XIcon weight="bold" size={13} />
            </button>
          ) : null}
        </div>
        <SegmentedToggle
          items={isPhone ? PHONE_KIND_ITEMS : KIND_ITEMS}
          activeKey={kindFilter}
          onChange={(key) => onKindChange(key as DiscoverKindFilter)}
          size="sm"
          className={styles.kindToggle}
          aria-label="Filter by kind"
        />
      </div>

      {activeCategoryMeta ? (
        <div className={styles.pills}>
          <WhenPill variant="map" category={activeCategory} />
          <button type="button" className={`${styles.pill} ${styles.backPill}`} onClick={() => onCategoryChange(null)}>
            <CaretLeftIcon weight="bold" size={11} />
            <CategoryIcon category={activeCategoryMeta.id} size={14} weight="regular" />
            {activeCategoryMeta.shortLabel}
          </button>
          <button
            type="button"
            className={`${styles.pill} ${activeSubcategory === null ? styles.pillActive : ''}`}
            onClick={() => onSubcategoryChange(null)}
          >
            All {activeCategoryMeta.shortLabel}
          </button>
          {subcategories.map((sub) => (
            <button
              key={sub}
              type="button"
              className={`${styles.pill} ${activeSubcategory === sub ? styles.pillActive : ''}`}
              onClick={() => onSubcategoryChange(activeSubcategory === sub ? null : sub)}
            >
              {sub}
            </button>
          ))}
        </div>
      ) : (
        <div className={styles.pills}>
          <WhenPill variant="map" />
          <button
            type="button"
            className={`${styles.pill} ${activeCategory === null ? styles.pillActive : ''}`}
            onClick={() => onCategoryChange(null)}
          >
            All
          </button>
          {orderedCategories.map((cat) => (
            <button key={cat.id} type="button" className={styles.pill} onClick={() => onCategoryChange(cat.id)}>
              <CategoryIcon category={cat.id} size={14} weight="regular" />
              {cat.shortLabel}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
