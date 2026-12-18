'use client';

import { useCallback, useMemo, useRef, useState } from 'react';

import type { OrganizerRow } from '@offmap/db';

import { OrganizerDashboard } from '@/components/organizer/organizer-dashboard';
import { OrganizerStatusCard } from '@/components/organizer/organizer-status-card';
import { useAutoTour } from '@/components/tour/tour-provider';
import { SegmentedToggle } from '@/components/ui/segmented-toggle';
import { useMarketConfig } from '@/lib/market-context';
import { useProfileActivity } from '@/lib/use-profile-activity';
import { AccountSettingsDrawer } from './account-settings-drawer';
import { MySubmissionsSection } from './my-submissions-section';
import { ProfileHeader } from './profile-header';
import { ProfileMap, type MapMode } from './profile-map';
import { ProfilePlacePanel } from './profile-place-panel';
import { ProfileStats } from './profile-stats';
import { TownSquareSection } from './town-square-section';
import styles from './profile-experience.module.css';

type ProfileExperienceProps = {
  email: string | null;
  phone: string | null;
  organizer?: OrganizerRow | null;
  wantsOrganizer?: boolean;
  reviewNote?: string | null;
};

export function ProfileExperience({
  email,
  phone,
  organizer = null,
  wantsOrganizer = false,
  reviewNote = null,
}: ProfileExperienceProps) {
  const isOrganizer = organizer?.status === 'approved';
  const activity = useProfileActivity();
  const marketConfig = useMarketConfig();
  const mapSectionRef = useRef<HTMLElement>(null);

  const [mode, setMode] = useState<MapMode>('all');
  const [spotlightKey, setSpotlightKey] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useAutoTour(isOrganizer ? 'organizer' : 'member');

  const counts = useMemo(() => {
    const c = { all: activity.places.length, been: 0, saved: 0, shared: 0 };
    for (const p of activity.places) {
      if (p.statuses.has('been')) c.been++;
      if (p.statuses.has('saved')) c.saved++;
      if (p.statuses.has('shared')) c.shared++;
    }
    return c;
  }, [activity.places]);

  const visiblePlaces = useMemo(
    () => (mode === 'all' ? activity.places : activity.places.filter((p) => p.statuses.has(mode))),
    [activity.places, mode]
  );

  const modeItems = useMemo(
    () => [
      { key: 'all', label: `All · ${counts.all}` },
      { key: 'been', label: `Been · ${counts.been}` },
      { key: 'saved', label: `Saved · ${counts.saved}` },
      { key: 'shared', label: `Shared Pics · ${counts.shared}` },
    ],
    [counts]
  );

  const changeMode = useCallback((next: MapMode) => {
    setMode(next);
    setSpotlightKey(null);
    setSelectedKey(null);
  }, []);

  const handlePinClick = useCallback((key: string) => {
    setSpotlightKey(key);
    setSelectedKey(null);
  }, []);

  const clearSpotlight = useCallback(() => {
    setSpotlightKey(null);
  }, []);

  const handleSelect = useCallback((key: string | null) => {
    setSelectedKey(key);
    if (key) setSpotlightKey(key);
  }, []);

  const jumpToMap = useCallback(
    (next: MapMode) => {
      changeMode(next);
      mapSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    [changeMode]
  );

  const jumpToSquare = useCallback(() => {
    document.getElementById('town-square')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  const closeSettings = useCallback(() => setSettingsOpen(false), []);

  // Approved organizers get their dashboard in place of the explorer map,
  // stats and Town Square. Map/Saved stay reachable from the main nav.
  if (isOrganizer) {
    return (
      <>
        <ProfileHeader
          profile={activity.profile}
          fallbackName={email?.split('@')[0] ?? phone ?? 'Organizer'}
          level={activity.stats.level}
          topCategories={[]}
          loading={activity.loading}
          onOpenSettings={() => setSettingsOpen(true)}
          organizer={organizer}
        />
        <OrganizerDashboard organizer={organizer} />
        <AccountSettingsDrawer open={settingsOpen} onClose={closeSettings} email={email} phone={phone} />
      </>
    );
  }

  return (
    <>
      <ProfileHeader
        profile={activity.profile}
        fallbackName={email?.split('@')[0] ?? phone ?? 'Explorer'}
        level={activity.stats.level}
        topCategories={activity.topCategories}
        loading={activity.loading}
        onOpenSettings={() => setSettingsOpen(true)}
        mapMakerCount={activity.stats.suggestionsApproved}
      >
        <ProfileStats
          stats={activity.stats}
          loading={activity.loading}
          onJumpToMap={jumpToMap}
          onJumpToSquare={jumpToSquare}
        />
      </ProfileHeader>

      <OrganizerStatusCard organizer={organizer} wantsOrganizer={wantsOrganizer} reviewNote={reviewNote} />

      <MySubmissionsSection />

      {activity.error ? (
        <p className={styles.error} role="alert">
          Some of your activity couldn’t load. Refresh to try again.
        </p>
      ) : null}

      <section className={styles.mapSection} ref={mapSectionRef} aria-labelledby="my-map-title">
        <div className={styles.mapHead} data-tour="profile-map">
          <div>
            <span className={styles.eyebrow}>Field notes</span>
            <h2 className={styles.sectionTitle} id="my-map-title">
              My Map <span className={styles.titleDot}>·</span> {marketConfig.shortName}
            </h2>
          </div>
          <SegmentedToggle
            items={modeItems}
            activeKey={mode}
            onChange={(key) => changeMode(key as MapMode)}
            size="sm"
            aria-label="Map filter"
          />
        </div>

        <div className={styles.mapGrid}>
          <ProfileMap
            places={visiblePlaces}
            mode={mode}
            spotlightKey={spotlightKey}
            hoverKey={hoverKey}
            onPinClick={handlePinClick}
            onBackgroundClick={clearSpotlight}
          />
          <ProfilePlacePanel
            places={visiblePlaces}
            mode={mode}
            loading={activity.loading}
            spotlightKey={spotlightKey}
            selectedKey={selectedKey}
            onSelect={handleSelect}
            onHover={setHoverKey}
            onClearSpotlight={clearSpotlight}
          />
        </div>
      </section>

      <TownSquareSection
        posts={activity.feedbackPosts}
        loading={activity.loading}
        onSubmitted={activity.refreshFeedback}
      />

      <AccountSettingsDrawer open={settingsOpen} onClose={closeSettings} email={email} phone={phone} />
    </>
  );
}
