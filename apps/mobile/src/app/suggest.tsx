import { DateTimePicker } from '@expo/ui/community/datetime-picker';
import { SegmentedControl } from '@expo/ui/community/segmented-control';
import { getProfile, updateCommunitySubmission, type ProfileRow } from '@offmap/db';
import { useMutation } from '@tanstack/react-query';
import { Stack, useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Palette } from '@/constants/theme';
import { submitCommunitySubmission } from '@/data/submissions';
import { useAuth } from '@/lib/auth-context';
import { pickAndCompressPhoto, uploadSubmissionPhoto } from '@/lib/upload-photo';
import { supabase } from '@/lib/supabase';

type Kind = 'event' | 'place';

const priceOptions = ['< $10', '$10-$20', '$20-$30', '$30-$40', '$40-$50', '$50+', 'Donation encouraged', 'Custom'];

export default function SuggestEventScreen() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();
  const [profile, setProfile] = useState<ProfileRow | null>(null);

  const [kind, setKind] = useState<Kind>('event');
  const [name, setName] = useState('');
  const [link, setLink] = useState('');
  const [address, setAddress] = useState('');
  const [dateTime, setDateTime] = useState<Date | null>(null);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [priceOption, setPriceOption] = useState<string | null>(null);
  const [customPrice, setCustomPrice] = useState('');
  const [description, setDescription] = useState('');
  const [photo, setPhoto] = useState<{ uri: string; width: number; height: number } | null>(null);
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
    mutationFn: async (input: Parameters<typeof submitCommunitySubmission>[0]) => {
      const submission = await submitCommunitySubmission(input);
      // The submission itself is already saved at this point — a failed
      // image attach (a rejected photo, a flaky upload) shouldn't block
      // navigating away or invite a duplicate resubmit. Same ordering as
      // feedback/new.tsx's mutationFn.
      if (photo && supabase && user) {
        try {
          const imageStoragePath = await uploadSubmissionPhoto(supabase, photo, submission.id, user.id);
          await updateCommunitySubmission(supabase, submission.id, { imageStoragePath });
        } catch (err) {
          console.error('failed to attach submission image', err);
        }
      }
      return submission;
    },
    onSuccess: () => router.back(),
  });

  async function handlePickPhoto() {
    const picked = await pickAndCompressPhoto();
    if (picked) setPhoto(picked);
  }

  function handleSubmit() {
    setFormError(null);

    if (!name.trim() || !link.trim() || !address.trim()) {
      setFormError('Please fill out all required fields.');
      return;
    }
    if (kind === 'event' && !dateTime) {
      setFormError('Please choose a date and time for this event.');
      return;
    }
    if (!user) {
      setFormError('Please sign in to submit.');
      return;
    }

    const priceText =
      kind === 'event' ? (priceOption === 'Custom' ? customPrice.trim() || null : priceOption) : null;

    mutation.mutate({
      kind,
      name: name.trim(),
      link: link.trim(),
      address: address.trim(),
      startTime: kind === 'event' ? dateTime!.toISOString() : null,
      priceText,
      description: description.trim() || null,
      submittedByUserId: user.id,
    });
  }

  if (authLoading) {
    return (
      <ThemedView style={styles.container}>
        <Stack.Screen options={{ title: 'Share an event' }} />
        <SafeAreaView edges={['top']} style={styles.content} />
      </ThemedView>
    );
  }

  if (!user) {
    return (
      <ThemedView style={styles.container}>
        <Stack.Screen options={{ title: 'Share an event' }} />
        <SafeAreaView edges={['top']} style={styles.content}>
          <View style={styles.hero}>
            <View style={styles.heroIcon}>
              <MapMarkerPlusIcon />
            </View>
            <View style={styles.heroCopy}>
              <ThemedText style={styles.title}>Know about an event? Put it on the map!</ThemedText>
              <ThemedText style={styles.subtitle}>
                Sign in to submit an event or place — so we know who to thank.
              </ThemedText>
            </View>
          </View>
          <Pressable style={styles.submitButton} onPress={() => router.push('/sign-in')}>
            <ThemedText style={styles.submitButtonText}>Sign in</ThemedText>
          </Pressable>
        </SafeAreaView>
      </ThemedView>
    );
  }

  return (
    <ThemedView style={styles.container}>
      <Stack.Screen options={{ title: 'Share an event' }} />
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <SafeAreaView edges={['top']} style={styles.hero}>
          <View style={styles.heroIcon}>
            <MapMarkerPlusIcon />
          </View>
          <View style={styles.heroCopy}>
            <ThemedText style={styles.title}>Know about an event? Put it on the map!</ThemedText>
            <ThemedText style={styles.subtitle}>
              Share a lead, flyer, link, or rumor so someone nearby can check it out.
            </ThemedText>
          </View>
        </SafeAreaView>

        <View style={styles.form}>
          <View style={styles.field}>
            <SegmentedControl
              values={['Event', 'Place']}
              selectedIndex={kind === 'event' ? 0 : 1}
              onValueChange={(value) => setKind(value === 'Event' ? 'event' : 'place')}
            />
          </View>

          <Pressable style={styles.imageButton} onPress={handlePickPhoto}>
            <ThemedText style={styles.imageButtonLabel}>
              {photo ? 'Photo attached' : 'Add a pic or poster (optional)'}
            </ThemedText>
            <SymbolView name={{ ios: 'photo', web: 'image' }} size={16} tintColor={Palette.sunflowerGold} />
          </Pressable>

          <Field
            label={kind === 'event' ? 'Event name*' : 'Place name*'}
            placeholder={kind === 'event' ? 'Jazz night behind the bookstore' : 'The corner bookstore'}
            value={name}
            onChangeText={setName}
          />
          <Field
            label="Official website or post*"
            placeholder="https://..."
            keyboardType="url"
            value={link}
            onChangeText={setLink}
          />
          <Field
            label="Address*"
            placeholder="Street address or cross streets"
            value={address}
            onChangeText={setAddress}
          />

          {kind === 'event' ? (
            <View style={styles.field}>
              <ThemedText style={styles.label}>Date &amp; time*</ThemedText>
              <Pressable
                style={styles.inputShell}
                onPress={() => setShowDatePicker((visible) => !visible)}>
                <ThemedText style={styles.input}>
                  {dateTime ? formatDateTime(dateTime) : 'Select date & time'}
                </ThemedText>
              </Pressable>
              {showDatePicker ? (
                <DateTimePicker
                  mode="datetime"
                  value={dateTime ?? new Date()}
                  minimumDate={new Date()}
                  onValueChange={(_event, date) => {
                    setDateTime(date);
                    setShowDatePicker(false);
                  }}
                  onDismiss={() => setShowDatePicker(false)}
                />
              ) : null}
            </View>
          ) : null}

          {kind === 'event' ? (
            <View style={styles.field}>
              <ThemedText style={styles.label}>Price</ThemedText>
              <ScrollView
                contentContainerStyle={styles.categoryRail}
                horizontal
                showsHorizontalScrollIndicator={false}>
                {priceOptions.map((option) => (
                  <Pressable
                    key={option}
                    onPress={() => setPriceOption(option)}
                    style={[styles.categoryPill, priceOption === option && styles.categoryPillActive]}>
                    <ThemedText
                      style={[styles.categoryPillText, priceOption === option && styles.categoryPillTextActive]}>
                      {option}
                    </ThemedText>
                  </Pressable>
                ))}
              </ScrollView>
              {priceOption === 'Custom' ? (
                <Field
                  label="Custom price"
                  placeholder="e.g. $15 suggested"
                  value={customPrice}
                  onChangeText={setCustomPrice}
                />
              ) : null}
            </View>
          ) : null}

          <Field
            label="Notes"
            multiline
            placeholder="What should people know before they go?"
            value={description}
            onChangeText={setDescription}
          />

          <View style={styles.field}>
            <ThemedText style={styles.label}>Who can we thank? ♥</ThemedText>
            <View style={styles.inputShell}>
              <ThemedText style={styles.input}>{profile?.username ?? user.email ?? 'Signed in'}</ThemedText>
            </View>
          </View>

          {formError ? <ThemedText style={styles.error}>{formError}</ThemedText> : null}
          {mutation.isError ? (
            <ThemedText style={styles.error}>Could not submit — try again.</ThemedText>
          ) : null}

          <Pressable style={styles.submitButton} onPress={handleSubmit} disabled={mutation.isPending}>
            <ThemedText style={styles.submitButtonText}>
              {mutation.isPending ? 'Sharing…' : 'Share suggestion'}
            </ThemedText>
          </Pressable>
        </View>
      </ScrollView>
    </ThemedView>
  );
}

function formatDateTime(date: Date): string {
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function Field({
  keyboardType,
  label,
  multiline,
  onChangeText,
  placeholder,
  value,
}: {
  keyboardType?: 'default' | 'url';
  label: string;
  multiline?: boolean;
  onChangeText?: (text: string) => void;
  placeholder: string;
  value?: string;
}) {
  return (
    <View style={styles.field}>
      <ThemedText style={styles.label}>{label}</ThemedText>
      <View style={[styles.inputShell, multiline && styles.inputShellTall]}>
        <TextInput
          keyboardType={keyboardType}
          multiline={multiline}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={Palette.powderBlue}
          style={[styles.input, multiline && styles.inputTall]}
          value={value}
        />
      </View>
    </View>
  );
}

function MapMarkerPlusIcon() {
  return (
    <SymbolView
      name={{ ios: 'mappin.and.ellipse' }}
      size={32}
      tintColor={Palette.deepNavy}
    />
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
    alignItems: 'center',
    flexDirection: 'row',
    gap: 14,
    paddingHorizontal: 18,
    paddingTop: 0,
  },
  heroIcon: {
    alignItems: 'center',
    backgroundColor: Palette.sunflowerGold,
    borderRadius: 16,
    height: 54,
    justifyContent: 'center',
    width: 54,
  },
  heroCopy: {
    flex: 1,
    gap: 4,
  },
  title: {
    color: Palette.mintCream,
    fontSize: 24,
    fontWeight: '800',
    lineHeight: 28,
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
  imageButton: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    flexDirection: 'row',
    gap: 6,
  },
  imageButtonLabel: {
    color: Palette.sunflowerGold,
    fontSize: 13,
    fontWeight: '700',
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
  categoryRail: {
    gap: 8,
    paddingRight: 18,
  },
  categoryPill: {
    backgroundColor: Palette.glassStrong,
    borderColor: Palette.bone,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 13,
    paddingVertical: 9,
  },
  categoryPillActive: {
    backgroundColor: Palette.sunflowerGold,
    borderColor: Palette.sunflowerGold,
  },
  categoryPillText: {
    color: Palette.mintCream,
    fontSize: 13,
    fontWeight: '700',
  },
  categoryPillTextActive: {
    color: Palette.deepNavy,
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
