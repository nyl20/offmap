import { ArrowRightIcon } from '@phosphor-icons/react/ssr';

import cardStyles from '@/components/ui/media-card.module.css';
import styles from './more-card.module.css';

type MoreCardProps = {
  /** Category name, used only for the accessible label. */
  label: string;
  onClick: () => void;
};

// Trailing tile on a homepage rail that has hit its preview limit — opens
// the same category drilldown as tapping that category's circle. The tile
// reuses media-card's .art box so it lines up with the image area of the
// event/place cards beside it.
export function MoreCard({ label, onClick }: MoreCardProps) {
  return (
    <div className={cardStyles.card}>
      <button type="button" className={styles.button} onClick={onClick} aria-label={`More ${label}`}>
        <span className={`${cardStyles.art} ${styles.tile}`}>
          <span className={styles.text}>More</span>
          <ArrowRightIcon weight="bold" size={22} />
        </span>
      </button>
    </div>
  );
}
