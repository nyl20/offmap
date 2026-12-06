import type { OrganizerRow } from '@offmap/db';
import { musicEmbed } from '@offmap/shared';

import styles from './music-player.module.css';

type MusicPlayerProps = {
  organizer: Pick<OrganizerRow, 'spotify_url' | 'soundcloud_url' | 'show_music_player' | 'display_name' | 'accent_color'>;
  compact?: boolean;
};

/** Spotify / SoundCloud embed from the organizer's profile links (opt-out via show_music_player). */
export function MusicPlayer({ organizer, compact = false }: MusicPlayerProps) {
  if (!organizer.show_music_player) return null;
  const embed = musicEmbed(organizer, { compact, color: organizer.accent_color ?? undefined });
  if (!embed) return null;
  return (
    <iframe
      className={styles.player}
      title={`${organizer.display_name} on ${embed.provider === 'spotify' ? 'Spotify' : 'SoundCloud'}`}
      src={embed.src}
      height={embed.height}
      loading="lazy"
      allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
    />
  );
}
