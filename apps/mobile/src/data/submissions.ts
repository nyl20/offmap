import { insertCommunitySubmission, type CommunitySubmissionInput, type CommunitySubmissionRow } from '@offmap/db';

import { isSupabaseConfigured, supabase } from '@/lib/supabase';

export type { CommunitySubmissionInput };

export async function submitCommunitySubmission(input: CommunitySubmissionInput): Promise<CommunitySubmissionRow> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured.');
  }

  return insertCommunitySubmission(supabase, input);
}
