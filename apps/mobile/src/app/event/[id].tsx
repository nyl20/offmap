import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import {
  getOrganizerById,
  isEventBeen,
  isEventSaved,
  markEventBeen,
  markGoing,
  saveEvent,
  unmarkEventBeen,
  unmarkGoing,
  unsaveEvent,
} from '@offmap/db';
import { organizerSocialLinks } from '@offmap/shared';
import { Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AstronautFlagIcon } from '@/components/astronaut-flag-icon';
import { PhotoRail } from '@/components/reviews/photo-rail';
import { ReviewsSection } from '@/components/reviews/reviews-section';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Palette } from '@/constants/theme';
import { fetchEventById } from '@/data/events';
import { mockEvents } from '@/data/mock-events';
import { useAuth } from '@/lib/auth-context';
import { supabase } from '@/lib/supabase';
import { track } from '@/lib/tracking';

export default function EventDetailScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const { id } = useLocalSearchParams<{ id: string }>();
  const mockEvent = mockEvents.find((item) => item.id === id);
  const { data: fetchedEvent, error, isLoading } = useQuery({
    enabled: Boolean(id && !mockEvent),
    queryKey: ['event', id],
    queryFn: () => fetchEventById(id),
  });
  const event = mockEvent ?? fetchedEvent ?? mockEvents[0];
  const eventDate = formatEventDate(event.startTime);
  const eventTime = `${formatEventTime(event.startTime)} - ${formatEventTime(event.endTime)}`;

  const { data: saved = false } = useQuery({
    queryKey: ['is-saved', user?.id, event.id],
    queryFn: () => (supabase && user ? isEventSaved(supabase, user.id, Number(event.id)) : false),
    enabled: Boolean(user) && !mockEvent,
  });

  async function handleToggleSave() {
    if (!user) {
      router.push('/sign-in');
      return;
    }
    if (!supabase) return;
    const eventId = Number(event.id);
    if (saved) await unsaveEvent(supabase, user.id, eventId);
    else await saveEvent(supabase, user.id, eventId);
    queryClient.setQueryData(['is-saved', user.id, event.id], !saved);
    queryClient.invalidateQueries({ queryKey: ['saved-events', user.id] });
  }

  const { data: been = false } = useQuery({
    queryKey: ['is-been', user?.id, event.id],
    queryFn: () => (supabase && user ? isEventBeen(supabase, user.id, Number(event.id)) : false),
    enabled: Boolean(user) && !mockEvent,
  });

  // Mirrors handleToggleSave exactly — a separate "been there" marker, not a
  // variant of saving/hearting.
  async function handleToggleBeen() {
    if (!user) {
      router.push('/sign-in');
      return;
    }
    if (!supabase) return;
    const eventId = Number(event.id);
    if (been) await unmarkEventBeen(supabase, user.id, eventId);
    else await markEventBeen(supabase, user.id, eventId);
    queryClient.setQueryData(['is-been', user.id, event.id], !been);
  }

  const numericId = Number(event.id);
  const isReal = !mockEvent && Boolean(fetchedEvent);

  useEffect(() => {
    if (isReal) track(numericId, 'view');
  }, [isReal, numericId]);

  const { data: organizer = null } = useQuery({
    queryKey: ['organizer', event.organizerId],
    queryFn: () => (supabase && event.organizerId ? getOrganizerById(supabase, event.organizerId) : null),
    enabled: Boolean(event.organizerId),
  });

  const { data: going = false } = useQuery({
    queryKey: ['is-going', user?.id, event.id],
    queryFn: async () => {
      if (!supabase || !user) return false;
      const { data } = await supabase
        .from('event_going')
        .select('event_id')
        .eq('user_id', user.id)
        .eq('event_id', numericId)
        .maybeSingle();
      return data != null;
    },
    enabled: Boolean(user) && isReal,
  });
  // Local +/-1 on top of the fetched going_count so the number reacts instantly.
  const [goingDelta, setGoingDelta] = useState(0);
  const goingCount = Math.max(0, (event.goingCount ?? 0) + goingDelta);

  async function handleToggleGoing() {
    if (!user) {
      router.push('/sign-in');
      return;
    }
    if (!supabase) return;
    if (going) await unmarkGoing(supabase, user.id, numericId);
    else await markGoing(supabase, user.id, numericId);
    setGoingDelta((d) => d + (going ? -1 : 1));
    queryClient.setQueryData(['is-going', user.id, event.id], !going);
  }

  if (!mockEvent && isLoading) {
    return (
      <ThemedView style={[styles.container, styles.loadingState]}>
        <Stack.Screen options={{ title: 'Event' }} />
        <ThemedText style={styles.bodyText}>Loading event...</ThemedText>
      </ThemedView>
    );
  }

  return (
    <ThemedView style={styles.container}>
      <Stack.Screen options={{ title: event.title }} />
      <ScrollView showsVerticalScrollIndicator={false}>
        <SafeAreaView edges={['top']} style={styles.hero}>
          <View style={styles.heroImage}>
            <View style={styles.heroGlow} />
            <View style={styles.heroStage} />
            <View style={[styles.heroShape, styles.heroShapeOne]} />
            <View style={[styles.heroShape, styles.heroShapeTwo]} />
            <View style={[styles.heroShape, styles.heroShapeThree]} />
          </View>

          <View style={styles.heroCopy}>
            <View style={styles.heroTopRow}>
              <ThemedText style={styles.categoryLabel}>{event.category}</ThemedText>
              {!mockEvent ? (
                <View style={styles.heroActions}>
                  <Pressable
                    accessibilityLabel={been ? 'Remove visited mark' : 'Mark as been here'}
                    onPress={handleToggleBeen}
                    style={styles.saveButton}>
                    <AstronautFlagIcon size={28} color={been ? Palette.sunflowerGold : Palette.mintCream} />
                  </Pressable>
                  <Pressable
                    accessibilityLabel={saved ? 'Remove from saved' : 'Save'}
                    onPress={handleToggleSave}
                    style={styles.saveButton}>
                    <SymbolView
                      name={{ ios: saved ? 'heart.fill' : 'heart', web: 'favorite' }}
                      size={24}
                      weight="bold"
                      tintColor={saved ? Palette.coral : Palette.mintCream}
                    />
                  </Pressable>
                </View>
              ) : null}
            </View>
            <ThemedText style={styles.title}>{event.title}</ThemedText>
            <View style={styles.venueRow}>
              <SymbolView name={{ ios: 'map', web: 'map' }} size={16} tintColor={Palette.sunflowerGold} />
              <ThemedText numberOfLines={2} style={styles.venueText}>
                {event.venueName} - {event.address}
              </ThemedText>
            </View>
          </View>
        </SafeAreaView>

        <View style={styles.content}>
          <View style={styles.factsGrid}>
            <Fact icon={{ ios: 'calendar', web: 'calendar_month' }} label="Date" value={eventDate} />
            <Fact icon={{ ios: 'clock', web: 'schedule' }} label="Hours" value={eventTime} />
            <Fact
              icon={{ ios: 'ticket', web: 'confirmation_number' }}
              label="Cost"
              value={event.price ?? 'Unknown'}
            />
            <Fact icon={{ ios: 'map', web: 'map' }} label="Location" value={event.venueName} />
          </View>

          {isReal ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: going }}
              onPress={handleToggleGoing}
              style={[styles.goingButton, going && styles.goingButtonActive]}>
              <SymbolView
                name={{ ios: going ? 'checkmark.circle.fill' : 'hand.wave', web: going ? 'check_circle' : 'waving_hand' }}
                size={17}
                tintColor={Palette.paper}
              />
              <ThemedText style={styles.goingText}>
                {going ? 'Going' : 'I’m going'}
                {goingCount > 0 ? ` · ${goingCount}` : ''}
              </ThemedText>
            </Pressable>
          ) : null}

          {organizer ? (
            <Section title="Presented by">
              <ThemedText style={styles.organizerName}>
                {organizer.display_name}
                {organizer.verified ? ' ✓' : ''}
              </ThemedText>
              {organizer.bio ? <ThemedText style={styles.bodyText}>{organizer.bio}</ThemedText> : null}
              <View style={styles.tagRow}>
                {organizerSocialLinks(organizer).map((link) => (
                  <Pressable
                    key={link.id}
                    accessibilityRole="link"
                    accessibilityLabel={`${link.label}: ${link.display}`}
                    onPress={() => {
                      track(numericId, 'social_click');
                      Linking.openURL(link.url);
                    }}
                    style={styles.tag}>
                    <ThemedText style={styles.tagText}>
                      {link.id === 'instagram' || link.id === 'tiktok' ? `${link.label} ${link.display}` : link.label}
                    </ThemedText>
                  </Pressable>
                ))}
              </View>
            </Section>
          ) : null}

          <Section title="Overview">
            <ThemedText style={styles.bodyText}>{event.description}</ThemedText>
            <View style={styles.tagRow}>
              {event.tags.map((tag) => (
                <View key={tag} style={styles.tag}>
                  <ThemedText style={styles.tagText}>{tag}</ThemedText>
                </View>
              ))}
            </View>
          </Section>

          <Section title="How this got posted">
            <View style={styles.sharedNote}>
              <View style={styles.sharedAvatar}>
                <ThemedText style={styles.sharedAvatarText}>
                  {(event.sharedBy ?? event.sourceName ?? 'O').slice(0, 1)}
                </ThemedText>
              </View>
              <View style={styles.sharedCopy}>
                <ThemedText style={styles.sharedTitle}>
                  {event.sharedBy ?? event.sourceName ?? 'OFFMAP'} shared this
                </ThemedText>
                <ThemedText style={styles.sharedMeta}>
                  {event.sharedByHandle ?? event.categoryLabels?.join(', ') ?? '@offmap'} -{' '}
                  {event.heardAt ?? 'approved event source'}
                </ThemedText>
                <ThemedText style={styles.sharedBody}>
                  &ldquo;{event.communityNote ?? event.description}&rdquo;
                </ThemedText>
                <ThemedText style={styles.confirmedText}>
                  {error ? 'Could not refresh this event from Supabase.' : 'Reviewed for display on OFFMAP'}
                </ThemedText>
              </View>
            </View>
          </Section>

          {!mockEvent ? (
            <Section title="Photo Gallery">
              <PhotoRail eventId={Number(event.id)} name={event.title} />
            </Section>
          ) : null}

          {!mockEvent ? (
            <Section title="Reviews">
              <ReviewsSection eventId={Number(event.id)} />
            </Section>
          ) : null}

          <Section title="External Links">
            {event.sourceUrl ? (
              <Pressable
                accessibilityRole="link"
                onPress={() => {
                  if (isReal) track(numericId, 'link_click');
                  Linking.openURL(event.sourceUrl!);
                }}
                style={styles.externalLink}>
                <View style={styles.externalIcon}>
                  <SymbolView name={{ ios: 'safari', web: 'search' }} size={17} tintColor={Palette.paper} />
                </View>
                <View style={styles.externalCopy}>
                  <ThemedText style={styles.externalTitle}>Official website</ThemedText>
                  <ThemedText numberOfLines={1} style={styles.externalUrl}>
                    {event.sourceUrl}
                  </ThemedText>
                </View>
                <SymbolView
                  name={{ ios: 'chevron.right', web: 'chevron_right' }}
                  size={15}
                  tintColor={Palette.sunflowerGold}
                />
              </Pressable>
            ) : (
              <ThemedText style={styles.bodyText}>No official link has been added yet.</ThemedText>
            )}
          </Section>
        </View>
      </ScrollView>
    </ThemedView>
  );
}

function Fact({
  icon,
  label,
  value,
}: {
  icon:
    | { ios: 'calendar'; web: 'calendar_month' }
    | { ios: 'clock'; web: 'schedule' }
    | { ios: 'ticket'; web: 'confirmation_number' }
    | { ios: 'map'; web: 'map' };
  label: string;
  value: string;
}) {
  return (
    <View style={styles.factCard}>
      <View style={styles.factIcon}>
        <SymbolView name={icon} size={17} tintColor={Palette.paper} />
      </View>
      <View>
        <ThemedText style={styles.factLabel}>{label}</ThemedText>
      <ThemedText numberOfLines={2} style={styles.factValue}>
        {value}
      </ThemedText>

      </View>
      
    </View>
  );
}

function Section({ children, title }: { children: React.ReactNode; title: string }) {
  return (
    <View style={styles.section}>
      <ThemedText style={styles.sectionTitle}>{title}</ThemedText>
      {children}
    </View>
  );
}

function formatEventDate(value: string) {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(new Date(value));
}

function formatEventTime(value: string) {
  return new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(value));
}

const styles = StyleSheet.create({
  goingButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
    marginBottom: 20,
  },
  goingButtonActive: {
    backgroundColor: 'rgba(147, 90, 191, 0.35)',
    borderColor: 'rgba(147, 90, 191, 0.8)',
  },
  goingText: {
    fontSize: 15,
    fontWeight: '700',
  },
  organizerName: {
    fontSize: 17,
    fontWeight: '800',
    marginBottom: 6,
  },
  container: {
    backgroundColor: Palette.deepNavy,
    flex: 1,
  },
  loadingState: {
    justifyContent: 'center',
    padding: 24,
  },
  hero: {
    gap: 18,
    paddingHorizontal: 20,
    paddingTop: 8,
  },
  heroImage: {
    height: 220,
    overflow: 'hidden',
    borderRadius: 12,
    backgroundColor: Palette.glassBlue,
  },
  heroGlow: {
    position: 'absolute',
    top: 26,
    right: 28,
    width: 122,
    height: 122,
    borderRadius: 61,
    backgroundColor: Palette.sunflowerGold,
  },
  heroStage: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 78,
    backgroundColor: 'rgba(6, 26, 50, 0.48)',
  },
  heroShape: {
    position: 'absolute',
    borderRadius: 8,
  },
  heroShapeOne: {
    left: 30,
    bottom: 46,
    width: 84,
    height: 44,
    backgroundColor: Palette.sunflowerGold,
    transform: [{ rotate: '-10deg' }],
  },
  heroShapeTwo: {
    right: 52,
    bottom: 34,
    width: 64,
    height: 72,
    backgroundColor: Palette.powderBlue,
    transform: [{ rotate: '11deg' }],
  },
  heroShapeThree: {
    left: 126,
    top: 54,
    width: 44,
    height: 44,
    backgroundColor: Palette.coral,
  },
  heroCopy: {
    gap: 8,
  },
  heroTopRow: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  heroActions: {
    flexDirection: 'row',
    gap: 6,
  },
  saveButton: {
    alignItems: 'center',
    height: 40,
    justifyContent: 'center',
    width: 40,
  },
  categoryLabel: {
    color: Palette.sunflowerGold,
    fontSize: 12,
    fontWeight: '800',
    textTransform: 'capitalize',
  },
  title: {
    color: Palette.mintCream,
    fontSize: 34,
    fontWeight: '800',
    lineHeight: 38,
  },
  venueRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 8,
  },
  venueText: {
    flex: 1,
    color: Palette.powderBlue,
    fontSize: 15,
    fontWeight: '500',
    lineHeight: 20,
  },
  content: {
    gap: 26,
    padding: 20,
    paddingBottom: 120,
  },
  factsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: 12,
  },
  factCard: {
    width: '48%',
    minHeight: 86,
    gap: 8,
    padding: 14,
    borderRadius: 10,
    backgroundColor: Palette.glassStrong,
    borderColor: Palette.bone,
    borderWidth: 2,
    flexDirection: 'row'
  },
  factIcon: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: Palette.powderBlue,
  },
  factLabel: {
    color: Palette.sunflowerGold,
    fontSize: 12,
    fontWeight: '800',
  },
  factValue: {
    color: Palette.mintCream,
    fontSize: 15,
    fontWeight: '600',
    lineHeight: 19,
  },
  section: {
    gap: 12,
  },
  sectionTitle: {
    color: Palette.mintCream,
    fontSize: 22,
    fontWeight: '800',
    lineHeight: 28,
  },
  bodyText: {
    color: Palette.powderBlue,
    fontSize: 16,
    fontWeight: '500',
    lineHeight: 24,
  },
  tagRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  tag: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: Palette.glassBlue,
  },
  tagText: {
    color: Palette.paper,
    fontSize: 12,
    fontWeight: '800',
  },
  sharedNote: {
    flexDirection: 'row',
    gap: 12,
    padding: 14,
    borderRadius: 10,
    backgroundColor: Palette.glassStrong,
    borderColor: Palette.bone,
    borderWidth: 2,
  },
  sharedAvatar: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: Palette.sunflowerGold,
  },
  sharedAvatarText: {
    color: Palette.deepNavy,
    fontSize: 15,
    fontWeight: '700',
  },
  sharedCopy: {
    flex: 1,
    gap: 4,
  },
  sharedTitle: {
    color: Palette.mintCream,
    fontSize: 15,
    fontWeight: '700',
    lineHeight: 20,
  },
  sharedMeta: {
    color: Palette.powderBlue,
    fontSize: 12,
    fontWeight: '500',
    lineHeight: 17,
  },
  sharedBody: {
    color: Palette.mintCream,
    fontSize: 14,
    fontWeight: '500',
    lineHeight: 21,
  },
  confirmedText: {
    color: Palette.sunflowerGold,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 16,
  },
  externalLink: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 12,
    padding: 14,
    borderRadius: 10,
    backgroundColor: Palette.glassStrong,
    borderColor: Palette.bone,
    borderWidth: 2,
  },
  externalIcon: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: Palette.powderBlue,
  },
  externalCopy: {
    flex: 1,
    gap: 2,
  },
  externalTitle: {
    color: Palette.mintCream,
    fontSize: 15,
    fontWeight: '800',
  },
  externalUrl: {
    color: Palette.powderBlue,
    fontSize: 12,
    fontWeight: '500',
  },
});
