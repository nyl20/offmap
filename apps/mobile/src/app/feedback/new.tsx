import { SegmentedControl } from '@expo/ui/community/segmented-control';
import {
  getProfile,
  updateFeedbackPost,
  type FeedbackKind,
  type FeedbackVisibility,
  type ProfileRow,
} from '@offmap/db';
import { useMutation } from '@tanstack/react-query';
import { Stack, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { KindIcon } from '@/components/feedback/kind-icon';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Palette } from '@/constants/theme';
import { submitFeedbackPost } from '@/data/feedback';
import { useAuth } from '@/lib/auth-context';
import { supabase } from '@/lib/supabase';
import { pickAndCompressPhoto, uploadFeedbackPhoto } from '@/lib/upload-photo';

const KIND_OPTIONS: { key: FeedbackKind; label: string }[] = [
  { key: 'feature', label: 'Feature idea' },
  { key: 'bug', label: 'Bug report' },
];

export default function NewFeedbackScreen() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();
  const [profile, setProfile] = useState<ProfileRow | null>(null);

  const [kind, setKind] = useState<FeedbackKind>('feature');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<FeedbackVisibility>('public');
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [image, setImage] = useState<{ uri: string; width: number; height: number } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!user || !supabase) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setProfile(null);
      return;
    }
    getProfile(supabase, user.id).then(setProfile).catch(() => setProfile(null));
  }, [user]);

  const mutation = useMutation({
    mutationFn: async () => {
      if (!user) throw new Error('Not signed in');
      const post = await submitFeedbackPost({
        kind,
        title: title.trim(),
        description: description.trim(),
        authorId: user.id,
        isAnonymous,
        visibility,
      });
      // The post itself is already saved at this point — a failed image
      // attach (a rejected photo, a flaky upload) shouldn't block
      // navigating to it or invite a duplicate resubmit.
      if (image && supabase) {
        try {
          const imagePath = await uploadFeedbackPhoto(supabase, image, post.id, user.id);
          await updateFeedbackPost(supabase, post.id, { imagePath });
        } catch (err) {
          console.error('failed to attach feedback image', err);
        }
      }
      return post;
    },
    onSuccess: (post) => router.replace(`/feedback/${post.id}`),
  });

  async function handlePickImage() {
    const picked = await pickAndCompressPhoto();
    if (picked) setImage(picked);
  }

  function handleSubmit() {
    setFormError(null);
    if (!title.trim() || !description.trim()) {
      setFormError('Please add a title and a description.');
      return;
    }
    mutation.mutate();
  }

  if (authLoading) {
    return (
      <ThemedView style={styles.container}>
        <Stack.Screen options={{ title: 'Share feedback' }} />
        <SafeAreaView edges={['top']} style={styles.content} />
      </ThemedView>
    );
  }

  if (!user) {
    return (
      <ThemedView style={styles.container}>
        <Stack.Screen options={{ title: 'Share feedback' }} />
        <SafeAreaView edges={['top']} style={styles.content}>
          <ThemedText style={styles.title}>Have an idea or found a bug?</ThemedText>
          <ThemedText style={styles.subtitle}>Sign in to share it with the team and other users.</ThemedText>
          <Pressable style={styles.submitButton} onPress={() => router.push('/sign-in')}>
            <ThemedText style={styles.submitButtonText}>Sign in</ThemedText>
          </Pressable>
        </SafeAreaView>
      </ThemedView>
    );
  }

  return (
    <ThemedView style={styles.container}>
      <Stack.Screen options={{ title: 'Share feedback' }} />
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <SafeAreaView edges={['top']} style={styles.hero}>
          <ThemedText style={styles.title}>Have an idea or found a bug?</ThemedText>
          <ThemedText style={styles.subtitle}>Let other users upvote it, or send it straight to the dev team.</ThemedText>
        </SafeAreaView>

        <View style={styles.form}>
          <View style={styles.field}>
            <ThemedText style={styles.label}>What is this?</ThemedText>
            <View style={styles.kindRow}>
              {KIND_OPTIONS.map((option) => (
                <Pressable
                  key={option.key}
                  style={[styles.kindPill, kind === option.key && styles.kindPillActive]}
                  onPress={() => setKind(option.key)}>
                  <KindIcon kind={option.key} size={15} color={kind === option.key ? Palette.deepNavy : undefined} />
                  <ThemedText style={[styles.kindPillText, kind === option.key && styles.kindPillTextActive]}>
                    {option.label}
                  </ThemedText>
                </Pressable>
              ))}
            </View>
          </View>

          <View style={styles.field}>
            <ThemedText style={styles.label}>Title*</ThemedText>
            <View style={styles.inputShell}>
              <TextInput
                style={styles.input}
                placeholder={kind === 'bug' ? 'The map crashes when…' : 'Add a dark mode toggle'}
                placeholderTextColor={Palette.powderBlue}
                value={title}
                onChangeText={setTitle}
              />
            </View>
          </View>

          <View style={styles.field}>
            <ThemedText style={styles.label}>Description*</ThemedText>
            <View style={[styles.inputShell, styles.inputShellTall]}>
              <TextInput
                style={[styles.input, styles.inputTall]}
                placeholder="What should we know? Steps to reproduce, why it'd help, etc."
                placeholderTextColor={Palette.powderBlue}
                multiline
                value={description}
                onChangeText={setDescription}
              />
            </View>
          </View>

          <Pressable style={styles.imageButton} onPress={handlePickImage}>
            <ThemedText style={styles.imageButtonLabel}>{image ? 'Photo attached' : 'Attach a photo (optional)'}</ThemedText>
          </Pressable>

          <View style={styles.field}>
            <ThemedText style={styles.label}>Who sees this?</ThemedText>
            <SegmentedControl
              values={['Public board', 'Just the dev team']}
              selectedIndex={visibility === 'public' ? 0 : 1}
              onValueChange={(value) => setVisibility(value === 'Public board' ? 'public' : 'dev_only')}
            />
          </View>

          <View style={styles.switchRow}>
            <View style={styles.switchCopy}>
              <ThemedText style={styles.label}>Post anonymously</ThemedText>
              <ThemedText style={styles.hint}>
                {isAnonymous ? 'Shown as "Anonymous".' : `Otherwise, shown as "${profile?.username ?? 'you'}".`}
              </ThemedText>
            </View>
            <Switch
              value={isAnonymous}
              onValueChange={setIsAnonymous}
              trackColor={{ false: Palette.glassStrong, true: Palette.sunflowerGold }}
            />
          </View>

          {formError ? <ThemedText style={styles.error}>{formError}</ThemedText> : null}
          {mutation.isError ? <ThemedText style={styles.error}>Could not submit — try again.</ThemedText> : null}

          <Pressable style={styles.submitButton} onPress={handleSubmit} disabled={mutation.isPending}>
            <ThemedText style={styles.submitButtonText}>{mutation.isPending ? 'Sharing…' : 'Share feedback'}</ThemedText>
          </Pressable>
        </View>
      </ScrollView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: Palette.deepNavy,
    flex: 1,
  },
  content: {
    gap: 18,
    paddingBottom: 40,
  },
  hero: {
    gap: 6,
    paddingHorizontal: 18,
  },
  title: {
    color: Palette.mintCream,
    fontSize: 22,
    fontWeight: '800',
    lineHeight: 27,
  },
  subtitle: {
    color: Palette.powderBlue,
    fontSize: 14,
    fontWeight: '600',
    lineHeight: 19,
  },
  form: {
    gap: 14,
    paddingHorizontal: 18,
  },
  field: {
    gap: 7,
  },
  label: {
    color: Palette.mintCream,
    fontSize: 13,
    fontWeight: '700',
  },
  hint: {
    color: Palette.powderBlue,
    fontSize: 12,
    fontWeight: '600',
  },
  kindRow: {
    flexDirection: 'row',
    gap: 8,
  },
  kindPill: {
    alignItems: 'center',
    backgroundColor: Palette.glassStrong,
    borderColor: Palette.bone,
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  kindPillActive: {
    backgroundColor: Palette.sunflowerGold,
    borderColor: Palette.sunflowerGold,
  },
  kindPillText: {
    color: Palette.mintCream,
    fontSize: 13,
    fontWeight: '700',
  },
  kindPillTextActive: {
    color: Palette.deepNavy,
  },
  inputShell: {
    alignItems: 'center',
    backgroundColor: Palette.glassStrong,
    borderColor: Palette.bone,
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: 'row',
    minHeight: 46,
    paddingHorizontal: 13,
  },
  inputShellTall: {
    alignItems: 'flex-start',
    minHeight: 116,
    paddingTop: 12,
  },
  input: {
    color: Palette.mintCream,
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
  },
  inputTall: {
    minHeight: 90,
    textAlignVertical: 'top',
  },
  imageButton: {
    alignSelf: 'flex-start',
  },
  imageButtonLabel: {
    color: Palette.sunflowerGold,
    fontSize: 13,
    fontWeight: '700',
  },
  switchRow: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  switchCopy: {
    gap: 3,
    flex: 1,
  },
  error: {
    color: Palette.coral,
    fontSize: 13,
    fontWeight: '700',
  },
  submitButton: {
    alignItems: 'center',
    backgroundColor: Palette.sunflowerGold,
    borderRadius: 10,
    justifyContent: 'center',
    minHeight: 50,
  },
  submitButtonText: {
    color: Palette.deepNavy,
    fontSize: 15,
    fontWeight: '800',
  },
});
