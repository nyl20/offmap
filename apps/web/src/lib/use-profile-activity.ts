'use client';

import { useCallback, useEffect, useState } from 'react';

import {
  getApprovedSubmissionsByUser,
  getBeenEventIds,
  getBeenVenueIds,
  getEventsByIds,
  getFeedbackPostsByAuthor,
  getPhotosByUploader,
  getProfile,
  getSavedEventIds,
  getSavedVenueIds,
  getVenuesByIds,
  type MyFeedbackPostRow,
  type ProfileRow,
} from '@offmap/db';
import { CATEGORIES, resolveDisplayImageUrl, type CategoryMeta, venuePrimaryCategory, venueRowHasPage } from '@offmap/shared';

import { useAuth } from '@/lib/auth-context';
import { getBrowserSupabase } from '@/lib/supabase/client';

export type PlaceStatus = 'been' | 'saved' | 'shared';

export type ProfilePhoto = { id: number; url: string };

// One entry per venue/event the user has any relationship with — a place
// that's both been-to and photographed is a single entry with two statuses,
// so the map never stacks duplicate markers on the same coordinate.
export type ProfilePlace = {
  key: string;
  kind: 'venue' | 'event';
  id: number;
  name: string;
  subtitle: string;
  address: string | null;
  lat: number;
  lng: number;
  imageUrl: string | null;
  categories: string[];
  startTime: string | null;
  endTime: string | null;
  description: string | null;
  statuses: Set<PlaceStatus>;
  photos: ProfilePhoto[]; // the user's own uploads here, newest first
  // Whether /venue|event/[id] renders. Always true for events; a venue that
  // has since become host-only with nothing on has no page (venueHasPage).
  hasPage: boolean;
};

export type ExplorerLevel = {
  name: string;
  points: number;
  floor: number;
  next: { name: string; at: number } | null;
};

export type ProfileStats = {
  been: number;
  saved: number;
  photos: number;
  ideas: number;
  bugs: number;
  neighborhoods: number;
  photoLikes: number;
  upvotesEarned: number;
  // Event/place suggestions a human has approved (promoted onto the map).
  // Pending and discarded suggestions never count.
  suggestionsApproved: number;
  suggestedEvents: number;
  suggestedPlaces: number;
  level: ExplorerLevel;
};

// Points weight effort and how much it adds for everyone else: an approved
// suggestion puts a brand-new spot on the map, a photo or notice takes more
// than tapping a heart. Purely client-side flair — nothing is persisted.
// Keep in sync with the rule line in components/account/profile-stats.tsx.
export const POINTS = { been: 2, saved: 1, photo: 3, notice: 2, suggestion: 5 } as const;

type PointInputs = Pick<ProfileStats, 'been' | 'saved' | 'photos' | 'ideas' | 'bugs' | 'suggestionsApproved'>;

function pointsFor(s: PointInputs): number {
  return (
    s.been * POINTS.been +
    s.saved * POINTS.saved +
    s.photos * POINTS.photo +
    (s.ideas + s.bugs) * POINTS.notice +
    s.suggestionsApproved * POINTS.suggestion
  );
}

const LEVELS = [
  { name: 'Wanderer', at: 0 },
  { name: 'Explorer', at: 15 },
  { name: 'Cartographer', at: 40 },
  { name: 'Local Legend', at: 100 },
];

function levelFor(points: number): ExplorerLevel {
  let index = 0;
  for (let i = 0; i < LEVELS.length; i++) if (points >= LEVELS[i].at) index = i;
  const next = LEVELS[index + 1] ?? null;
  return { name: LEVELS[index].name, points, floor: LEVELS[index].at, next };
}

const SHORT_DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

function publicPhotoUrl(path: string): string {
  return getBrowserSupabase().storage.from('user-photos').getPublicUrl(path).data.publicUrl;
}

type ActivityState = {
  profile: ProfileRow | null;
  places: ProfilePlace[];
  feedbackPosts: MyFeedbackPostRow[];
  stats: ProfileStats;
  topCategories: CategoryMeta[];
};

const EMPTY_STATS: ProfileStats = {
  been: 0,
  saved: 0,
  photos: 0,
  ideas: 0,
  bugs: 0,
  neighborhoods: 0,
  photoLikes: 0,
  upvotesEarned: 0,
  suggestionsApproved: 0,
  suggestedEvents: 0,
  suggestedPlaces: 0,
  level: levelFor(0),
};

const EMPTY: ActivityState = { profile: null, places: [], feedbackPosts: [], stats: EMPTY_STATS, topCategories: [] };

function feedbackStats(posts: MyFeedbackPostRow[]) {
  return {
    ideas: posts.filter((p) => p.kind === 'feature').length,
    bugs: posts.filter((p) => p.kind === 'bug').length,
    upvotesEarned: posts.reduce((sum, p) => sum + p.upvote_count, 0),
  };
}

function withFeedback(state: ActivityState, posts: MyFeedbackPostRow[]): ActivityState {
  const stats = { ...state.stats, ...feedbackStats(posts) };
  return { ...state, feedbackPosts: posts, stats: { ...stats, level: levelFor(pointsFor(stats)) } };
}

export function useProfileActivity() {
  const { user, loading: authLoading } = useAuth();
  const [state, setState] = useState<ActivityState>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    // useAuth() briefly reports no user while its own client-side check is
    // still resolving — keep showing skeletons until it settles rather than
    // flashing the empty states.
    if (authLoading) return;
    if (!user) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLoading(false);
      return;
    }

    let cancelled = false;
    async function load() {
      const supabase = getBrowserSupabase();
      const userId = user!.id;
      try {
        const [
          profile,
          beenVenueIds,
          beenEventIds,
          savedVenueIds,
          savedEventIds,
          uploadedPhotos,
          feedbackPosts,
          approvedSubmissions,
        ] = await Promise.all([
            getProfile(supabase, userId),
            getBeenVenueIds(supabase, userId),
            getBeenEventIds(supabase, userId),
            getSavedVenueIds(supabase, userId),
            getSavedEventIds(supabase, userId),
            getPhotosByUploader(supabase, userId),
            getFeedbackPostsByAuthor(supabase, userId),
            getApprovedSubmissionsByUser(supabase, userId),
          ]);

        const photoVenueIds = uploadedPhotos.filter((p) => p.venue_id != null).map((p) => p.venue_id!);
        const photoEventIds = uploadedPhotos.filter((p) => p.event_id != null).map((p) => p.event_id!);
        const [venues, events] = await Promise.all([
          getVenuesByIds(supabase, Array.from(new Set([...beenVenueIds, ...savedVenueIds, ...photoVenueIds]))),
          getEventsByIds(supabase, Array.from(new Set([...beenEventIds, ...savedEventIds, ...photoEventIds]))),
        ]);

        const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
        const placesByKey = new Map<string, ProfilePlace>();
        const neighborhoodByKey = new Map<string, string | null>();

        for (const v of venues) {
          if (v.latitude == null || v.longitude == null) continue;
          const key = `venue-${v.id}`;
          const category = venuePrimaryCategory(v);
          const area = v.neighborhood ?? v.city ?? v.address;
          placesByKey.set(key, {
            key,
            kind: 'venue',
            id: v.id,
            name: v.name,
            subtitle: [area, category?.shortLabel].filter(Boolean).join(' · '),
            address: v.address_line ?? v.address,
            lat: v.latitude,
            lng: v.longitude,
            imageUrl: resolveDisplayImageUrl(v, supabaseUrl),
            categories: v.categories,
            startTime: null,
            endTime: null,
            description: v.description,
            statuses: new Set(),
            photos: [],
            hasPage: venueRowHasPage(v),
          });
          neighborhoodByKey.set(key, v.neighborhood);
        }
        for (const e of events) {
          const venue = e.venues;
          if (!venue || venue.latitude == null || venue.longitude == null) continue;
          const key = `event-${e.id}`;
          placesByKey.set(key, {
            key,
            kind: 'event',
            id: e.id,
            name: e.title,
            subtitle: [venue.name, SHORT_DATE.format(new Date(e.start_time))].join(' · '),
            address: venue.address_line ?? venue.address,
            lat: venue.latitude,
            lng: venue.longitude,
            imageUrl: resolveDisplayImageUrl(e, supabaseUrl) ?? resolveDisplayImageUrl(venue, supabaseUrl),
            categories: e.categories,
            startTime: e.start_time,
            endTime: e.end_time,
            description: e.description,
            statuses: new Set(),
            photos: [],
            hasPage: true,
          });
          neighborhoodByKey.set(key, venue.neighborhood);
        }

        const mark = (key: string, status: PlaceStatus) => placesByKey.get(key)?.statuses.add(status);
        beenVenueIds.forEach((id) => mark(`venue-${id}`, 'been'));
        beenEventIds.forEach((id) => mark(`event-${id}`, 'been'));
        savedVenueIds.forEach((id) => mark(`venue-${id}`, 'saved'));
        savedEventIds.forEach((id) => mark(`event-${id}`, 'saved'));
        // uploadedPhotos is already newest-first, so photos[0] is the most
        // recent — that's the one the Shared Pics marker thumbnails.
        for (const photo of uploadedPhotos) {
          const key = photo.venue_id != null ? `venue-${photo.venue_id}` : `event-${photo.event_id}`;
          const place = placesByKey.get(key);
          if (!place) continue;
          place.statuses.add('shared');
          place.photos.push({ id: photo.id, url: publicPhotoUrl(photo.storage_path) });
        }

        const places = Array.from(placesByKey.values()).filter((p) => p.statuses.size > 0);

        const neighborhoods = new Set(
          places
            .filter((p) => p.statuses.has('been'))
            .map((p) => neighborhoodByKey.get(p.key))
            .filter((n): n is string => !!n)
        );

        const categoryCounts = new Map<string, number>();
        for (const place of places) {
          if (!place.statuses.has('been') && !place.statuses.has('saved')) continue;
          for (const c of place.categories) categoryCounts.set(c, (categoryCounts.get(c) ?? 0) + 1);
        }
        const topCategories = CATEGORIES.filter((c) => categoryCounts.has(c.id))
          .sort((a, b) => (categoryCounts.get(b.id) ?? 0) - (categoryCounts.get(a.id) ?? 0))
          .slice(0, 4);

        const been = beenVenueIds.length + beenEventIds.length;
        const saved = savedVenueIds.length + savedEventIds.length;
        const counts = {
          been,
          saved,
          photos: uploadedPhotos.length,
          ...feedbackStats(feedbackPosts),
          suggestionsApproved: approvedSubmissions.length,
          suggestedEvents: approvedSubmissions.filter((s) => s.kind === 'event').length,
          suggestedPlaces: approvedSubmissions.filter((s) => s.kind === 'place').length,
        };

        if (cancelled) return;
        setState({
          profile,
          places,
          feedbackPosts,
          topCategories,
          stats: {
            ...counts,
            neighborhoods: neighborhoods.size,
            photoLikes: uploadedPhotos.reduce((sum, p) => sum + p.like_count, 0),
            level: levelFor(pointsFor(counts)),
          },
        });
      } catch (err) {
        console.error('failed to load profile activity', err);
        if (!cancelled) setError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [user, authLoading]);

  // Re-pulls just the user's feedback posts after a Town Square submission,
  // so the stats + "your notices" strip update without reloading the map.
  const refreshFeedback = useCallback(async () => {
    if (!user) return;
    try {
      const posts = await getFeedbackPostsByAuthor(getBrowserSupabase(), user.id);
      setState((prev) => withFeedback(prev, posts));
    } catch (err) {
      console.error('failed to refresh feedback posts', err);
    }
  }, [user]);

  return { ...state, loading, error, refreshFeedback };
}
