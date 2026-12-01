import { SegmentedControl } from '@expo/ui/community/segmented-control';
import { getBeenEventIds, getEventsByIds, getPhotosByUploader, getSavedEventIds } from '@offmap/db';
import Mapbox from '@rnmapbox/maps';
import Constants from 'expo-constants';
import { Image } from 'expo-image';
import { Stack } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AstronautFlagIcon } from '@/components/astronaut-flag-icon';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Palette } from '@/constants/theme';
import { useAuth } from '@/lib/auth-context';
import { supabase } from '@/lib/supabase';

const mapboxAccessToken: string | undefined = Constants.expoConfig?.extra?.mapboxToken;
if (mapboxAccessToken) {
  Mapbox.setAccessToken(mapboxAccessToken);
}

type MapMode = 'been' | 'hearted' | 'shared';
const MODE_LABELS = ['Been', 'Hearted', 'Shared Photos'];
const MODE_KEYS: MapMode[] = ['been', 'hearted', 'shared'];

type MapPlace = {
  key: string;
  lat: number;
  lng: number;
  name: string;
  thumbnailPath?: string;
};

// A new, separate screen from OffmapMap (the Discover tab) — that one is
// tightly coupled to its own mock event feed (see its own header comment);
// this queries the signed-in user's real activity instead. Mobile v1 is
// event-only (see the implementation plan) — there's no venue detail
// screen here to mark "been"/attach photos to, so this map never shows
// venues, only events.
export default function TheirMapScreen() {
  const { user } = useAuth();
  const [mode, setMode] = useState<MapMode>('been');
  const [places, setPlaces] = useState<Record<MapMode, MapPlace[]>>({ been: [], hearted: [], shared: [] });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user || !supabase) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLoading(false);
      return;
    }

    let cancelled = false;
    async function load() {
      try {
        const [beenEventIds, savedEventIds, uploadedPhotos] = await Promise.all([
          getBeenEventIds(supabase!, user!.id),
          getSavedEventIds(supabase!, user!.id),
          getPhotosByUploader(supabase!, user!.id),
        ]);

        const photoEventIds = uploadedPhotos.filter((p) => p.event_id != null).map((p) => p.event_id!);
        const allEventIds = Array.from(new Set([...beenEventIds, ...savedEventIds, ...photoEventIds]));
        const events = await getEventsByIds(supabase!, allEventIds);
        const eventById = new Map(events.map((e) => [e.id, e]));

        function placeFromEventId(id: number): MapPlace | null {
          const e = eventById.get(id);
          if (!e?.venues || e.venues.latitude == null || e.venues.longitude == null) return null;
          return { key: `event-${id}`, lat: e.venues.latitude, lng: e.venues.longitude, name: e.title };
        }

        const been = beenEventIds.map(placeFromEventId).filter((p): p is MapPlace => p != null);
        const hearted = savedEventIds.map(placeFromEventId).filter((p): p is MapPlace => p != null);

        // One pin per event, thumbnailed with the most-recently-uploaded
        // photo there (uploadedPhotos is already ordered newest-first).
        const sharedByKey = new Map<string, MapPlace>();
        for (const photo of uploadedPhotos) {
          if (photo.event_id == null) continue;
          const base = placeFromEventId(photo.event_id);
          if (base && !sharedByKey.has(base.key)) {
            sharedByKey.set(base.key, { ...base, thumbnailPath: photo.storage_path });
          }
        }

        if (cancelled) return;
        setPlaces({ been, hearted, shared: Array.from(sharedByKey.values()) });
      } catch (err) {
        console.error('failed to load Their Map data', err);
        if (!cancelled) setPlaces({ been: [], hearted: [], shared: [] });
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [user]);

  function publicUrlFor(path: string): string {
    return supabase?.storage.from('user-photos').getPublicUrl(path).data.publicUrl ?? '';
  }

  const activePlaces = places[mode];

  const bounds = useMemo(() => {
    if (activePlaces.length === 0) return undefined;
    const lats = activePlaces.map((p) => p.lat);
    const lngs = activePlaces.map((p) => p.lng);
    return {
      ne: [Math.max(...lngs), Math.max(...lats)] as [number, number],
      sw: [Math.min(...lngs), Math.min(...lats)] as [number, number],
      paddingTop: 80,
      paddingBottom: 80,
      paddingLeft: 60,
      paddingRight: 60,
    };
  }, [activePlaces]);

  if (!mapboxAccessToken) {
    return (
      <ThemedView style={styles.container}>
        <SafeAreaView style={styles.content}>
          <ThemedText type="subtitle">Map token missing</ThemedText>
          <ThemedText themeColor="textSecondary">Add MAPBOX_TOKEN to your .env file, then reload the app.</ThemedText>
        </SafeAreaView>
      </ThemedView>
    );
  }

  return (
    <ThemedView style={styles.container}>
      <Stack.Screen options={{ title: 'Their Map' }} />
      <SafeAreaView style={styles.toggleRow} edges={['top']}>
        <SegmentedControl
          values={MODE_LABELS}
          selectedIndex={MODE_KEYS.indexOf(mode)}
          onValueChange={(value) => setMode(MODE_KEYS[MODE_LABELS.indexOf(value)])}
        />
      </SafeAreaView>

      {!loading && activePlaces.length === 0 ? (
        <View style={styles.emptyState}>
          <ThemedText style={styles.emptyTitle}>
            {mode === 'been' ? 'Nowhere marked yet' : mode === 'hearted' ? 'Nothing hearted yet' : 'No shared photos yet'}
          </ThemedText>
          <ThemedText themeColor="textSecondary" style={styles.emptySubtitle}>
            Mark an event as been there, heart your favorites, or share a photo to see it here.
          </ThemedText>
        </View>
      ) : null}

      <Mapbox.MapView scaleBarEnabled={false} style={styles.map} styleURL={Mapbox.StyleURL.Street}>
        <Mapbox.Camera
          animationMode="flyTo"
          animationDuration={600}
          bounds={bounds}
          defaultSettings={{ centerCoordinate: [-73.99, 40.72], zoomLevel: 10 }}
        />
        {activePlaces.map((place) => (
          <Mapbox.MarkerView key={place.key} coordinate={[place.lng, place.lat]}>
            <Pressable style={[styles.marker, mode === 'hearted' ? styles.markerHearted : null]}>
              {mode === 'shared' && place.thumbnailPath ? (
                <Image
                  contentFit="cover"
                  source={{ uri: publicUrlFor(place.thumbnailPath) }}
                  style={styles.markerImage}
                />
              ) : mode === 'been' ? (
                <AstronautFlagIcon size={16} color="#fff" />
              ) : null}
            </Pressable>
          </Mapbox.MarkerView>
        ))}
      </Mapbox.MapView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Palette.deepNavy,
  },
  content: {
    padding: 20,
    gap: 8,
  },
  toggleRow: {
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 10,
  },
  map: {
    flex: 1,
  },
  marker: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(14, 17, 32, 0.75)',
    borderWidth: 2,
    borderColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  markerHearted: {
    backgroundColor: Palette.coral,
  },
  markerImage: {
    width: '100%',
    height: '100%',
  },
  emptyState: {
    position: 'absolute',
    top: 70,
    left: 20,
    right: 20,
    zIndex: 2,
    padding: 16,
    borderRadius: 12,
    gap: 6,
    backgroundColor: Palette.glassStrong,
    borderWidth: 2,
    borderColor: Palette.bone,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '800',
  },
  emptySubtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
});
