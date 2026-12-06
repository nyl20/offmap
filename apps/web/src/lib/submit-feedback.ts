import { insertFeedbackPost, updateFeedbackPost, type FeedbackKind, type FeedbackPostRow, type FeedbackVisibility } from '@offmap/db';

import { getBrowserSupabase } from '@/lib/supabase/client';
import { uploadFeedbackPhoto } from '@/lib/upload-photo';

export type SubmitFeedbackInput = {
  kind: FeedbackKind;
  title: string;
  description: string;
  visibility: FeedbackVisibility;
  isAnonymous: boolean;
  authorId: string;
  file?: File | null;
};

// Shared by the full /feedback/new form and the profile page's quick
// Town Square cards. Insert first, then attach the optional image — the
// Storage path embeds the post's real id, so it can't be uploaded before.
// Throws only if the post itself fails to save. A failed image attach is
// logged and swallowed: the post already exists at that point, and failing
// the whole submission would invite a duplicate resubmit.
export async function submitFeedback(input: SubmitFeedbackInput): Promise<FeedbackPostRow> {
  const supabase = getBrowserSupabase();
  const post = await insertFeedbackPost(supabase, {
    kind: input.kind,
    title: input.title.trim(),
    description: input.description.trim(),
    authorId: input.authorId,
    isAnonymous: input.isAnonymous,
    visibility: input.visibility,
  });

  if (input.file) {
    try {
      const imagePath = await uploadFeedbackPhoto(supabase, input.file, post.id, input.authorId);
      await updateFeedbackPost(supabase, post.id, { imagePath });
    } catch (err) {
      console.error('failed to attach feedback image', err);
    }
  }

  return post;
}
