import 'server-only';

import { getEventById, getOrganizerById, type EventWithVenueRow, type OrganizerRow } from '@offmap/db';

import { getAdminSupabase } from './supabase/admin';
import { getServerSupabase } from './supabase/server';

const EVENT_SELECT = `
  id, venue_id, title, description, categories, sub_categories, start_time, end_time, event_kind,
  price_text, is_free, image_url, community_image_path, rating_avg, rating_count,
  source_url, ticket_url, organizer_name, is_featured, age_restriction, source_name, external_id, tags,
  organizer_id, going_count, cta_label,
  venues ( id, name, address, address_line, city, region, neighborhood, website_url, venue_opening_hours,
           latitude, longitude, image_url, community_image_path, is_permanent, is_host_only, live_event_count )
`;

// Event + organizer for the story image / QR poster. Public events load
// normally; an organizer can also load their own not-yet-public event
// (e.g. a scheduled drop) so they can prepare promo before it goes live.
export async function getEventForPromo(
  id: number
): Promise<{ event: EventWithVenueRow; organizer: OrganizerRow | null; ownedByViewer: boolean } | null> {
  const supabase = await getServerSupabase();
  const { data: auth } = await supabase.auth.getUser();
  let event = await getEventById(supabase, id).catch(() => null);
  let ownedByViewer = Boolean(event && auth.user && event.organizer_id === auth.user.id);

  if (!event && auth.user) {
    const { data } = await getAdminSupabase()
      .from('events')
      .select(EVENT_SELECT)
      .eq('id', id)
      .eq('organizer_id', auth.user.id)
      .maybeSingle();
    event = (data as unknown as EventWithVenueRow | null) ?? null;
    ownedByViewer = Boolean(event);
  }
  if (!event) return null;

  const organizer = event.organizer_id
    ? ownedByViewer
      ? (((await getAdminSupabase().from('organizers').select('*').eq('id', event.organizer_id).maybeSingle()).data as OrganizerRow | null) ?? null)
      : await getOrganizerById(supabase, event.organizer_id).catch(() => null)
    : null;
  return { event, organizer, ownedByViewer };
}

/** Inline a remote JPEG/PNG as a data URL (image renderers can't do WebP). */
export async function imageAsDataUrl(url: string | null): Promise<string | null> {
  if (!url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !/image\/(jpeg|png)/.test(type)) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > 4_000_000) return null;
    return `data:${type.split(';')[0]};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}
