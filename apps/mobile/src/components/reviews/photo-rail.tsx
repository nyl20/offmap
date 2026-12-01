import { getPhotosForEvent, type PhotoWithUploaderRow } from '@offmap/db';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Image } from 'expo-image';
import { SymbolView } from 'expo-symbols';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Palette } from '@/constants/theme';
import { useAuth } from '@/lib/auth-context';
import { supabase } from '@/lib/supabase';
import { pickAndCompressPhotos, uploadPickedPhotos } from '@/lib/upload-photo';
import { PhotoDetailSheet } from './photo-detail-sheet';

export const eventPhotosQueryKey = (eventId: number) => ['event-photos', eventId];

type PhotoRailProps = { eventId: number; name: string };

// Every community photo for this event — standalone contributions AND
// review-attached ones alike (ReviewsSection reads the same query key, so
// attaching a photo to a review there and invalidating this key keeps both
// in sync without a second round trip). Mirrors the web PhotoGallery's
// populated/empty split, re-skinned with this app's own RN primitives
// rather than the web CSS version.
export function PhotoRail({ eventId, name }: PhotoRailProps) {
  const router = useRouter();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [detailPhoto, setDetailPhoto] = useState<PhotoWithUploaderRow | null>(null);

  const { data: photos = [] } = useQuery({
    queryKey: eventPhotosQueryKey(eventId),
    queryFn: () => (supabase ? getPhotosForEvent(supabase, eventId) : Promise.resolve([] as PhotoWithUploaderRow[])),
  });

  async function handleAddPhoto() {
    if (!user) {
      router.push('/sign-in');
      return;
    }
    if (!supabase) return;
    const picked = await pickAndCompressPhotos();
    if (picked.length === 0) return;

    setUploading(true);
    setUploadError(null);
    try {
      const { errors } = await uploadPickedPhotos(supabase, picked, { eventId }, user.id);
      queryClient.invalidateQueries({ queryKey: eventPhotosQueryKey(eventId) });
      if (errors.length > 0) setUploadError(errors.join(' '));
    } catch (err) {
      console.error('failed to upload photos', err);
    } finally {
      setUploading(false);
    }
  }

  function publicUrlFor(path: string): string {
    return supabase?.storage.from('user-photos').getPublicUrl(path).data.publicUrl ?? '';
  }

  if (photos.length === 0) {
    return (
      <View style={styles.emptyCard}>
        <View style={styles.emptyIcon}>
          <SymbolView name={{ ios: 'camera.fill', web: 'photo_camera' }} size={24} tintColor={Palette.mintCream} />
        </View>
        <ThemedText style={styles.emptyTitle}>No Photos Yet</ThemedText>
        <ThemedText style={styles.emptySubtitle}>
          Capture the energy from {name} and show the community what the vibe was like.
        </ThemedText>
        <Pressable style={styles.emptyBtn} disabled={uploading} onPress={handleAddPhoto}>
          <SymbolView name={{ ios: 'arrow.up', web: 'upload' }} size={14} tintColor={Palette.deepNavy} />
          <ThemedText style={styles.emptyBtnLabel}>
            {uploading ? 'Uploading…' : 'Be the first to share a pic'}
          </ThemedText>
        </Pressable>
        {uploadError ? <ThemedText style={styles.errorText}>{uploadError}</ThemedText> : null}
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      <View style={styles.header}>
        <ThemedText style={styles.count}>
          {photos.length} photo{photos.length === 1 ? '' : 's'}
        </ThemedText>
        <Pressable style={styles.uploadBtn} disabled={uploading} onPress={handleAddPhoto}>
          <SymbolView name={{ ios: 'camera.fill', web: 'photo_camera' }} size={14} tintColor={Palette.mintCream} />
          <ThemedText style={styles.uploadLabel}>{uploading ? 'Uploading…' : 'Upload photos'}</ThemedText>
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={styles.rail} horizontal showsHorizontalScrollIndicator={false}>
        {photos.map((photo) => (
          <Pressable key={photo.id} onPress={() => setDetailPhoto(photo)}>
            <Image contentFit="cover" source={{ uri: publicUrlFor(photo.storage_path) }} style={styles.photo} />
          </Pressable>
        ))}
      </ScrollView>
      {uploadError ? <ThemedText style={styles.errorText}>{uploadError}</ThemedText> : null}
      {detailPhoto ? <PhotoDetailSheet photo={detailPhoto} onClose={() => setDetailPhoto(null)} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: 12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  count: {
    fontSize: 13,
    fontWeight: '700',
    color: Palette.powderBlue,
  },
  uploadBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: Palette.bone,
  },
  uploadLabel: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  rail: {
    gap: 12,
    paddingRight: 20,
  },
  photo: {
    width: 210,
    height: 144,
    borderRadius: 10,
    backgroundColor: Palette.glassBlue,
  },
  emptyCard: {
    alignItems: 'center',
    gap: 10,
    padding: 24,
    borderRadius: 12,
    backgroundColor: Palette.glassStrong,
    borderColor: Palette.bone,
    borderWidth: 2,
  },
  emptyIcon: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: Palette.powderBlue,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: '800',
  },
  emptySubtitle: {
    textAlign: 'center',
    fontSize: 13.5,
    lineHeight: 19,
    color: Palette.powderBlue,
  },
  emptyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 6,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 999,
    backgroundColor: Palette.sunflowerGold,
  },
  emptyBtnLabel: {
    fontSize: 13,
    fontWeight: '800',
    color: Palette.deepNavy,
  },
  errorText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: Palette.coral,
  },
});
