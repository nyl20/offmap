import type { FeedbackKind } from '@offmap/db';

// Rank is the 0-indexed position in getFeedbackPosts()'s already-sorted
// result — no separate ranking query, just slice-and-check.
export function feedbackTrophyEmoji(rank: number): string | null {
  if (rank === 0) return '🥇';
  if (rank === 1) return '🥈';
  if (rank === 2) return '🥉';
  return null;
}

export type FeedbackBylineInput = { kind: FeedbackKind; isAnonymous: boolean; username: string };

export function feedbackByline({ kind, isAnonymous, username }: FeedbackBylineInput): string {
  const verb = kind === 'bug' ? 'Reported' : 'Recommended';
  return `${verb} by ${isAnonymous ? 'Anonymous' : username}`;
}
