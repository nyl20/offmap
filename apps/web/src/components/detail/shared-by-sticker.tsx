import styles from './shared-by-sticker.module.css';

type SharedByStickerProps = {
  username: string;
  className?: string;
};

// "shared by @username" — a die-cut sticker slapped on the corner of a
// listing's hero, crediting the community member whose /suggest submission
// put it on the map. Pure decoration: no link (there are no public profile
// pages yet), so it's not focusable; the title gives hover text.
export function SharedBySticker({ username, className }: SharedByStickerProps) {
  return (
    <span
      className={`${styles.sticker} ${className ?? ''}`}
      title={`Thanks to @${username}, who shared this with OFFMAP`}
      aria-label={`Shared by @${username}`}
      role="note"
    >
      <svg className={styles.doodle} viewBox="0 0 24 28" aria-hidden="true">
        {/* map pin with a heart cut-out, drawn a bit wobbly on purpose */}
        <path
          d="M12 1.6c-5.4 0-9.6 4.1-9.6 9.3 0 6.4 7.7 13.6 9.1 14.9.3.3.7.3 1 0 1.4-1.3 9.1-8.6 9.1-14.9C21.6 5.7 17.4 1.6 12 1.6z"
          className={styles.pin}
        />
        <path
          d="M12 15.4s-4.1-2.6-4.1-5.3c0-1.4 1.1-2.4 2.3-2.4.8 0 1.5.4 1.8 1.1.3-.7 1-1.1 1.8-1.1 1.2 0 2.3 1 2.3 2.4 0 2.7-4.1 5.3-4.1 5.3z"
          className={styles.heart}
        />
      </svg>
      <span className={styles.text}>
        <span className={styles.label}>shared by</span>
        <span className={styles.name}>@{username}</span>
      </span>
    </span>
  );
}
