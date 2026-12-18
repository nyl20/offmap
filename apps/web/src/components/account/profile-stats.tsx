'use client';

import { useRouter } from 'next/navigation';
import {
  CameraIcon,
  FlagIcon,
  HeartIcon,
  HeartStraightIcon,
  MapPinPlusIcon,
  MapTrifoldIcon,
  ScrollIcon,
  ThumbsUpIcon,
} from '@phosphor-icons/react/ssr';

import { POINTS, type ProfileStats as Stats } from '@/lib/use-profile-activity';
import type { MapMode } from './profile-map';
import styles from './profile-stats.module.css';

type ProfileStatsProps = {
  stats: Stats;
  loading: boolean;
  onJumpToMap: (mode: MapMode) => void;
  onJumpToSquare: () => void;
};

function pad(n: number) {
  return n < 10 ? `0${n}` : String(n);
}

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

const POINTS_RULE = [
  `Been +${POINTS.been}`,
  `Save +${POINTS.saved}`,
  `Photo +${POINTS.photo}`,
  `Idea/bug +${POINTS.notice}`,
  `Approved suggestion +${POINTS.suggestion}`,
].join(' · ');

export function ProfileStats({ stats, loading, onJumpToMap, onJumpToSquare }: ProfileStatsProps) {
  const router = useRouter();
  const tiles = [
    {
      key: 'been',
      label: 'Places been',
      value: stats.been,
      icon: <FlagIcon size={16} weight="bold" />,
      tone: styles.toneBeen,
      onClick: () => onJumpToMap('been'),
    },
    {
      key: 'saved',
      label: 'Saved',
      value: stats.saved,
      icon: <HeartIcon size={16} weight="bold" />,
      tone: styles.toneSaved,
      onClick: () => onJumpToMap('saved'),
    },
    {
      key: 'shared',
      label: 'Photos shared',
      value: stats.photos,
      icon: <CameraIcon size={16} weight="bold" />,
      tone: styles.toneShared,
      onClick: () => onJumpToMap('shared'),
    },
    {
      key: 'notices',
      label: 'Ideas & bugs',
      sub: `${plural(stats.ideas, 'idea')} · ${plural(stats.bugs, 'bug')}`,
      value: stats.ideas + stats.bugs,
      icon: <ScrollIcon size={16} weight="bold" />,
      tone: styles.toneNotices,
      onClick: onJumpToSquare,
    },
    {
      // Only suggestions a human approved onto the map count — pending or
      // discarded ones don't show here or earn points.
      key: 'suggested',
      label: 'Spots added',
      sub:
        stats.suggestionsApproved > 0
          ? `${plural(stats.suggestedEvents, 'event')} · ${plural(stats.suggestedPlaces, 'place')}`
          : 'Suggest one →',
      value: stats.suggestionsApproved,
      icon: <MapPinPlusIcon size={16} weight="bold" />,
      tone: styles.toneSuggested,
      onClick: () => {
        const list = document.getElementById('my-suggestions');
        if (list) list.scrollIntoView({ behavior: 'smooth', block: 'start' });
        else router.push('/suggest');
      },
    },
  ];

  const { level } = stats;
  const progress = level.next ? Math.min(1, (level.points - level.floor) / (level.next.at - level.floor)) : 1;
  const toGo = level.next ? level.next.at - level.points : 0;

  return (
    <div className={styles.wrap} data-tour="profile-stats">
      <div className={styles.tiles}>
        {tiles.map((tile) => (
          <button key={tile.key} type="button" className={`${styles.tile} ${tile.tone}`} onClick={tile.onClick}>
            <span className={styles.tileIcon}>{tile.icon}</span>
            <span className={styles.value}>{loading ? '––' : pad(tile.value)}</span>
            <span className={styles.label}>{tile.label}</span>
            {tile.sub && !loading ? <span className={styles.sub}>{tile.sub}</span> : null}
          </button>
        ))}
      </div>

      <div className={styles.momentum}>
        <div className={styles.level}>
          <div className={styles.levelHead}>
            <span className={styles.levelName}>{level.name}</span>
            <span className={styles.levelHint}>
              {loading
                ? 'Tallying your trail…'
                : level.next
                  ? `${toGo} pt${toGo === 1 ? '' : 's'} to ${level.next.name}`
                  : 'Top tier — the city is yours'}
            </span>
          </div>
          <div
            className={styles.bar}
            role="progressbar"
            aria-label="Explorer level progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
          >
            <span className={styles.barFill} style={{ width: `${loading ? 0 : progress * 100}%` }} />
          </div>
          <span className={styles.levelRule}>{POINTS_RULE}</span>
        </div>

        <ul className={styles.chips}>
          <li className={styles.chip}>
            <MapTrifoldIcon size={15} weight="duotone" />
            <strong>{loading ? '–' : stats.neighborhoods}</strong> neighborhoods explored
          </li>
          <li className={styles.chip}>
            <HeartStraightIcon size={15} weight="duotone" />
            <strong>{loading ? '–' : stats.photoLikes}</strong> likes on your photos
          </li>
          <li className={styles.chip}>
            <ThumbsUpIcon size={15} weight="duotone" />
            <strong>{loading ? '–' : stats.upvotesEarned}</strong> upvotes earned
          </li>
        </ul>
      </div>
    </div>
  );
}
