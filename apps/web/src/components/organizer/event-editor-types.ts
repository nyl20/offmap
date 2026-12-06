// Shared by the client EventEditor and the server pages that prefill it
// (a 'use client' module's plain exports can't be used from the server).

export type EditorVenue = { id: number; name: string; address: string } | { id: null; name: string; address: string };

export type EventEditorInitial = {
  title: string;
  description: string;
  eventKind: 'event' | 'exhibition';
  startLocal: string;
  endLocal: string;
  categories: string[];
  subCategories: string;
  isFree: boolean;
  priceText: string;
  ageRestriction: string;
  ticketUrl: string;
  ctaLabel: string;
  existingImageUrl: string | null;
  venue: EditorVenue | null;
  /** '' = release immediately. */
  publishLocal: string;
  cohosts: EditorCohost[];
};

export type EditorCohost = { id: string; slug: string; displayName: string; status?: string };

export const EMPTY_EVENT: EventEditorInitial = {
  title: '',
  description: '',
  eventKind: 'event',
  startLocal: '',
  endLocal: '',
  categories: [],
  subCategories: '',
  isFree: false,
  priceText: '',
  ageRestriction: '',
  ticketUrl: '',
  ctaLabel: '',
  existingImageUrl: null,
  venue: null,
  publishLocal: '',
  cohosts: [],
};
