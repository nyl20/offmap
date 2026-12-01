import {
  insertFeedbackComment,
  insertFeedbackPost,
  removeFeedbackVote,
  upvoteFeedbackPost,
  type FeedbackCommentRow,
  type FeedbackPostRow,
  type InsertFeedbackCommentInput,
  type InsertFeedbackPostInput,
} from '@offmap/db';

import { isSupabaseConfigured, supabase } from '@/lib/supabase';

export type { InsertFeedbackCommentInput, InsertFeedbackPostInput };

export async function submitFeedbackPost(input: InsertFeedbackPostInput): Promise<FeedbackPostRow> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured.');
  }
  return insertFeedbackPost(supabase, input);
}

export async function submitFeedbackComment(input: InsertFeedbackCommentInput): Promise<FeedbackCommentRow> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured.');
  }
  return insertFeedbackComment(supabase, input);
}

export async function castFeedbackVote(userId: string, postId: number): Promise<void> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured.');
  }
  await upvoteFeedbackPost(supabase, userId, postId);
}

export async function retractFeedbackVote(userId: string, postId: number): Promise<void> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured.');
  }
  await removeFeedbackVote(supabase, userId, postId);
}
