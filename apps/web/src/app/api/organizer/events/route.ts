import { NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';

import { getAdminSupabase } from '@/lib/supabase/admin';
import { requireApprovedOrganizer } from '@/lib/organizer-auth';
import {
  PayloadError,
  createOrganizerEvent,
  expandSeries,
  recurrenceRule,
  refreshEventDisplay,
  resolveVenueId,
  syncCohosts,
  validateEventPayload,
} from '@/lib/organizer-events';

// Organizer event creation. events has no client write policy and
// insert_event/upsert_venue are service-role only, so writes go through
// here: identity from the session cookie, approval from organizers.status,
// then a service-role write.
export async function POST(request: Request) {
  const session = await requireApprovedOrganizer();
  if (!session.ok) return NextResponse.json({ error: session.error }, { status: session.status });

  try {
    const validated = validateEventPayload(await request.json(), session.organizer, session.user.id);
    if (new Date(validated.endIso ?? validated.startIso).getTime() < Date.now()) {
      throw new PayloadError('That event has already ended.');
    }

    const admin = getAdminSupabase();
    const venueId = await resolveVenueId(admin, validated.payload.venue, {
      market: validated.market,
      categories: validated.payload.categories,
      userId: session.user.id,
    });
    // A repeating event is N independent rows sharing a series_id.
    const occurrences = expandSeries(validated);
    const series = validated.payload.repeat
      ? { seriesId: crypto.randomUUID(), rule: recurrenceRule(validated.payload.repeat) }
      : null;
    const results: { id: number; claimed: boolean; live: boolean }[] = [];
    for (const occurrence of occurrences) {
      const { id, claimed } = await createOrganizerEvent(admin, occurrence, session.organizer, venueId, series);
      await syncCohosts(admin, id, validated.payload.cohostIds);
      results.push({ id, claimed, live: await refreshEventDisplay(admin, id) });
    }

    revalidatePath(`/organizer/${session.organizer.slug}`);
    const first = results[0];
    return NextResponse.json({
      id: first.id,
      ids: results.map((r) => r.id),
      claimed: first.claimed,
      live: first.live,
      scheduledFor: validated.publishIso,
    });
  } catch (err) {
    if (err instanceof PayloadError) return NextResponse.json({ error: err.message }, { status: 400 });
    console.error('organizer event create failed', err);
    return NextResponse.json({ error: 'Something went wrong saving your event — try again.' }, { status: 500 });
  }
}
