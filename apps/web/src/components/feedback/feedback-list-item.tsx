import Link from 'next/link';

import { feedbackByline, feedbackTrophyEmoji } from '@offmap/shared';
import type { FeedbackPostWithAuthorRow } from '@offmap/db';

import { KindIcon } from './kind-icon';
import styles from './feedback-board.module.css';

const RANK_CLASS = ['gold', 'silver', 'bronze'] as const;

type FeedbackListItemProps = {
  post: FeedbackPostWithAuthorRow;
  rank: number;
  upvoted: boolean;
  onToggleUpvote: () => void;
};

export function FeedbackListItem({ post, rank, upvoted, onToggleUpvote }: FeedbackListItemProps) {
  const trophy = feedbackTrophyEmoji(rank);
  const rankClass = rank < 3 ? styles[RANK_CLASS[rank]] : '';

  return (
    <li className={`${styles.item} ${rankClass}`}>
      <button
        type="button"
        className={`${styles.voteButton} ${upvoted ? styles.voteButtonActive : ''}`}
        onClick={onToggleUpvote}
        aria-pressed={upvoted}
        aria-label={upvoted ? 'Remove upvote' : 'Upvote'}
      >
        <span className={styles.voteArrow}>▲</span>
        <span className={styles.voteCount}>{post.upvote_count}</span>
      </button>

      <div className={styles.itemBody}>
        <div className={styles.itemTitleLine}>
          {trophy ? <span className={styles.trophy}>{trophy}</span> : null}
          <KindIcon kind={post.kind} size={15} />
          <Link href={`/feedback/${post.id}`} className={styles.itemTitle}>
            {post.title}
          </Link>
        </div>
        <p className={styles.itemByline}>
          {feedbackByline({ kind: post.kind, isAnonymous: post.is_anonymous, username: post.profiles.username })}
        </p>
      </div>
    </li>
  );
}
