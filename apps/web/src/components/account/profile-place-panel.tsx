'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CalendarBlankIcon,
  CameraIcon,
  CaretRightIcon,
  CompassIcon,
  FlagIcon,
  HeartIcon,
  MapPinIcon,
  XIcon,
} from '@phosphor-icons/react/ssr';
import { formatEventDateTime, getCategoryMeta } from '@offmap/shared';

import { BeenButton } from '@/components/ui/been-button';
import { EmptyState } from '@/components/ui/empty-state';
import { FavoriteButton } from '@/components/ui/favorite-button';
import { ImageLightbox } from '@/components/ui/image-lightbox';
import { Pill } from '@/components/ui/pill';
import type { PlaceStatus, ProfilePlace } from '@/lib/use-profile-activity';
import type { MapMode } from './profile-map';
import styles from './profile-place-panel.module.css';

const DESCRIPTION_LIMIT = 180;

const MODE_TITLE: Record<MapMode, string> = {
  all: 'All pins',
  been: "Places you've been",
  saved: 'Saved for later',
  shared: 'Your shared pics',
};

const EMPTY_COPY: Record<MapMode, { title: string; subtitle: string }> = {
  all: { title: 'Your map is a blank canvas', subtitle: 'Save, visit, or photograph a spot and it lands here.' },
  been: { title: 'Nowhere marked yet', subtitle: 'Mark a venue or event as been there to see it here.' },
  saved: { title: 'Nothing saved yet', subtitle: 'Tap the heart on an event or place to see it here.' },
  shared: { title: 'No shared pics yet', subtitle: 'Upload a photo to a venue or event to see it here.' },
};

const STATUS_META: Record<PlaceStatus, { label: string; icon: React.ReactNode; className: string }> = {
  been: { label: 'Been', icon: <FlagIcon size={11} weight="bold" />, className: styles.tagBeen },
  saved: { label: 'Saved', icon: <HeartIcon size={11} weight="bold" />, className: styles.tagSaved },
  shared: { label: 'Pics', icon: <CameraIcon size={11} weight="bold" />, className: styles.tagShared },
};
const STATUS_ORDER: PlaceStatus[] = ['been', 'saved', 'shared'];

type ProfilePlacePanelProps = {
  places: ProfilePlace[]; // already filtered to the active mode
  mode: MapMode;
  loading: boolean;
  spotlightKey: string | null;
  selectedKey: string | null;
  onSelect: (key: string | null) => void;
  onHover: (key: string | null) => void;
  onClearSpotlight: () => void;
};

export function ProfilePlacePanel({
  places,
  mode,
  loading,
  spotlightKey,
  selectedKey,
  onSelect,
  onHover,
  onClearSpotlight,
}: ProfilePlacePanelProps) {
  const selected = selectedKey ? places.find((p) => p.key === selectedKey) ?? null : null;
  const visible = spotlightKey ? places.filter((p) => p.key === spotlightKey) : places;

  return (
    <aside className={`${styles.panel} ${selected ? styles.panelFlush : ''}`} aria-label="Places on your map">
      {selected ? (
        <PlaceCard key={selected.key} place={selected} onBack={() => onSelect(null)} />
      ) : (
        <>
          <header className={styles.head}>
            <h3 className={styles.title}>{MODE_TITLE[mode]}</h3>
            <span className={styles.count}>{loading ? '—' : places.length}</span>
          </header>

          {spotlightKey ? (
            <button type="button" className={styles.spotlightChip} onClick={onClearSpotlight}>
              <span className={styles.spotlightDot} />
              Spotlighting 1 pin
              <span className={styles.spotlightClear}>
                Show all <XIcon size={11} weight="bold" />
              </span>
            </button>
          ) : null}

          {loading ? (
            <ul className={styles.list} aria-busy="true">
              {[0, 1, 2, 3].map((i) => (
                <li key={i} className={styles.skeleton} />
              ))}
            </ul>
          ) : visible.length === 0 ? (
            <div className={styles.empty}>
              <EmptyState
                icon={<CompassIcon weight="duotone" size={32} />}
                title={EMPTY_COPY[mode].title}
                subtitle={EMPTY_COPY[mode].subtitle}
              />
              <Link href="/discover" className={styles.emptyCta}>
                Go discover <ArrowRightIcon size={13} weight="bold" />
              </Link>
            </div>
          ) : (
            <ul className={styles.list}>
              {visible.map((place) => (
                <li key={place.key}>
                  <button
                    type="button"
                    className={`${styles.row} ${place.key === spotlightKey ? styles.rowSpotlit : ''}`}
                    onClick={() => onSelect(place.key)}
                    onMouseEnter={() => onHover(place.key)}
                    onMouseLeave={() => onHover(null)}
                    onFocus={() => onHover(place.key)}
                    onBlur={() => onHover(null)}
                  >
                    <Thumb place={place} mode={mode} />
                    <span className={styles.rowBody}>
                      <span className={styles.rowTitle}>{place.name}</span>
                      <span className={styles.rowMeta}>{place.subtitle}</span>
                      <span className={styles.tags}>
                        {STATUS_ORDER.filter((s) => place.statuses.has(s)).map((s) => (
                          <StatusTag key={s} status={s} />
                        ))}
                      </span>
                    </span>
                    <CaretRightIcon className={styles.rowCaret} size={14} weight="bold" />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <footer className={styles.foot}>
            {spotlightKey ? 'Tap the card to open it' : 'Tap a pin to spotlight it · tap a row to open'}
          </footer>
        </>
      )}
    </aside>
  );
}

function StatusTag({ status }: { status: PlaceStatus }) {
  const meta = STATUS_META[status];
  return (
    <span className={`${styles.tag} ${meta.className}`}>
      {meta.icon}
      {meta.label}
    </span>
  );
}

function Thumb({ place, mode }: { place: ProfilePlace; mode: MapMode }) {
  // In Shared Pics, thumbnail with the user's own photo — that's the point
  // of the filter. Elsewhere prefer the place's canonical image.
  const src = mode === 'shared' ? place.photos[0]?.url ?? place.imageUrl : place.imageUrl ?? place.photos[0]?.url;
  return (
    <span className={styles.thumb}>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" loading="lazy" />
      ) : (
        <MapPinIcon size={20} weight="duotone" />
      )}
    </span>
  );
}

function PlaceCard({ place, onBack }: { place: ProfilePlace; onBack: () => void }) {
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const href = `/${place.kind}/${place.id}`;
  const heroUrl = !imageFailed ? place.imageUrl ?? place.photos[0]?.url ?? null : place.photos[0]?.url ?? null;
  const categories = place.categories.map(getCategoryMeta).filter((c) => c != null).slice(0, 3);
  const description =
    place.description && place.description.length > DESCRIPTION_LIMIT
      ? `${place.description.slice(0, DESCRIPTION_LIMIT).trimEnd()}…`
      : place.description;

  return (
    <article className={styles.card}>
      <div className={styles.cardHero}>
        {heroUrl ? (
          <button
            type="button"
            className={styles.cardImageButton}
            onClick={() => setLightboxUrl(heroUrl)}
            aria-label={`View larger photo of ${place.name}`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={heroUrl} alt="" className={styles.cardImage} onError={() => setImageFailed(true)} />
          </button>
        ) : (
          <div className={styles.cardImageFallback}>
            <MapPinIcon size={36} weight="duotone" />
          </div>
        )}
        <button type="button" className={styles.backButton} onClick={onBack} aria-label="Back to list">
          <ArrowLeftIcon size={18} weight="bold" />
        </button>
        <FavoriteButton kind={place.kind} id={place.id} />
        <BeenButton kind={place.kind} id={place.id} />
        <span className={styles.kindBadge}>{place.kind === 'event' ? 'Event' : 'Venue'}</span>
      </div>

      <div className={styles.cardBody}>
        <h3 className={styles.cardTitle}>{place.name}</h3>
        <div className={styles.tags}>
          {STATUS_ORDER.filter((s) => place.statuses.has(s)).map((s) => (
            <StatusTag key={s} status={s} />
          ))}
        </div>

        <dl className={styles.facts}>
          {place.startTime ? (
            <div className={styles.fact}>
              <dt>
                <CalendarBlankIcon size={14} weight="bold" />
              </dt>
              <dd>{formatEventDateTime(place.startTime, place.endTime)}</dd>
            </div>
          ) : null}
          {place.address ? (
            <div className={styles.fact}>
              <dt>
                <MapPinIcon size={14} weight="bold" />
              </dt>
              <dd>{place.address}</dd>
            </div>
          ) : null}
        </dl>

        {categories.length > 0 ? (
          <div className={styles.categoryRow}>
            {categories.map((c) => (
              <Pill key={c.id} accent={c.accent}>
                {c.shortLabel}
              </Pill>
            ))}
          </div>
        ) : null}

        {description ? <p className={styles.description}>{description}</p> : null}

        {place.photos.length > 0 ? (
          <div className={styles.photoSection}>
            <span className={styles.eyebrow}>Your photos here</span>
            <div className={styles.photoStrip}>
              {place.photos.map((photo) => (
                <button
                  key={photo.id}
                  type="button"
                  className={styles.photoThumb}
                  onClick={() => setLightboxUrl(photo.url)}
                  aria-label="View your photo larger"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={photo.url} alt="" loading="lazy" />
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {place.hasPage ? (
          <Link href={href} className={styles.openButton}>
            Open {place.kind} page <ArrowRightIcon size={14} weight="bold" />
          </Link>
        ) : null}
      </div>

      {lightboxUrl ? (
        <ImageLightbox
          imageUrl={lightboxUrl}
          onClose={() => setLightboxUrl(null)}
          action={place.hasPage ? { label: place.kind === 'event' ? 'Go to event' : 'Go to venue', href } : undefined}
          caption={place.name}
        />
      ) : null}
    </article>
  );
}
