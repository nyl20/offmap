import { reportContent } from '@offmap/db';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Palette } from '@/constants/theme';
import { useAuth } from '@/lib/auth-context';
import { supabase } from '@/lib/supabase';

const REASONS: { value: 'spam' | 'offensive' | 'not_relevant' | 'other'; label: string }[] = [
  { value: 'spam', label: 'Spam' },
  { value: 'offensive', label: 'Offensive' },
  { value: 'not_relevant', label: "Doesn't belong here" },
  { value: 'other', label: 'Other' },
];

type ReportButtonProps = { reviewId?: number; photoId?: number; photoCommentId?: number };

// Same reactive-moderation posture as the web ReportButton — three reports
// on the same target auto-hides it (apply_report_threshold() in
// supabase/migrations_archive/20261201000000_add_reviews_and_photos.sql and
// 20261202000000_add_photo_social_and_been_there.sql).
export function ReportButton({ reviewId, photoId, photoCommentId }: ReportButtonProps) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);

  if (!user) return null;
  if (done) return <ThemedText style={styles.done}>Reported</ThemedText>;

  async function handleReport(reason: (typeof REASONS)[number]['value']) {
    setOpen(false);
    if (!supabase || !user) return;
    try {
      await reportContent(supabase, { reporterId: user.id, reviewId, photoId, photoCommentId, reason });
      setDone(true);
    } catch (err) {
      console.error('failed to report content', err);
    }
  }

  return (
    <View>
      <Pressable onPress={() => setOpen((v) => !v)}>
        <ThemedText style={styles.trigger}>Report</ThemedText>
      </Pressable>
      {open ? (
        <View style={styles.menu}>
          {REASONS.map((reason) => (
            <Pressable key={reason.value} style={styles.reason} onPress={() => handleReport(reason.value)}>
              <ThemedText style={styles.reasonText}>{reason.label}</ThemedText>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  trigger: {
    fontSize: 12,
    fontWeight: '700',
    color: Palette.powderBlue,
  },
  menu: {
    marginTop: 6,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: Palette.bone,
    backgroundColor: Palette.glassStrong,
    overflow: 'hidden',
  },
  reason: {
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  reasonText: {
    fontSize: 13,
    fontWeight: '600',
  },
  done: {
    fontSize: 12,
    fontWeight: '700',
    color: Palette.powderBlue,
  },
});
