// No 'food' category, deliberately — eating/drinking alone isn't a
// browsable category here; see offmap/data/ingestion/scrapers/classify.js's
// doc comment. A cafe/bar event still lands under 'art'/'music'/'market'/etc
// if it matches on some other hook.
export type EventCategory =
  | 'art'
  | 'music'
  | 'popup'
  | 'museum'
  | 'market'
  | 'other';

export type OffmapEvent = {
  id: string;
  title: string;
  description: string;
  category: EventCategory;
  startTime: string;
  endTime: string;
  venueName: string;
  address: string;
  latitude: number;
  longitude: number;
  imageUrl?: string;
  imageIsVenuePhoto?: boolean;
  sourceUrl?: string;
  sourceName?: string;
  price?: string;
  sharedBy?: string;
  sharedByHandle?: string;
  heardAt?: string;
  communityNote?: string;
  confirmations?: number;
  tags: string[];
  categoryLabels?: string[];
  createdAt: string;
  isFeatured: boolean;
  /** Set when an approved organizer posted/claimed this event (supabase/migrations/20261206000000_add_organizers.sql). */
  organizerId?: string;
  goingCount?: number;
};
