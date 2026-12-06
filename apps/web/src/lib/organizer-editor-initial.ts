import 'server-only';

import { utcIsoToZonedLocal } from '@offmap/shared';

import type { EventEditorInitial } from '@/components/organizer/event-editor-types';
import type { OwnedEventRow } from './organizer-events';

// Turns a stored event into the editor's form state. `duplicate` clears the
// dates (a copy is for the next occurrence) but keeps everything else.
export function editorInitialFromEvent(row: OwnedEventRow, timeZone: string, duplicate = false): EventEditorInitial {
  return {
    title: row.title,
    description: row.description ?? '',
    eventKind: row.event_kind,
    startLocal: duplicate ? '' : utcIsoToZonedLocal(row.start_time, timeZone),
    endLocal: duplicate || !row.end_time ? '' : utcIsoToZonedLocal(row.end_time, timeZone),
    categories: row.categories,
    subCategories: row.sub_categories.join(', '),
    isFree: row.is_free,
    priceText: row.price_text ?? '',
    ageRestriction: row.age_restriction ?? '',
    ticketUrl: row.ticket_url ?? '',
    ctaLabel: row.cta_label ?? '',
    existingImageUrl: row.image_url,
    venue: row.venues ? { id: row.venues.id, name: row.venues.name, address: row.venues.address } : null,
    // A released drop has nothing left to schedule; a pending one keeps its time.
    publishLocal:
      !duplicate && row.publish_at && new Date(row.publish_at).getTime() > Date.now()
        ? utcIsoToZonedLocal(row.publish_at, timeZone)
        : '',
    cohosts: (row.event_cohosts ?? [])
      .filter((c) => c.organizers && c.status !== 'declined')
      .map((c) => ({ id: c.organizers!.id, slug: c.organizers!.slug, displayName: c.organizers!.display_name, status: c.status })),
  };
}
