import { NextResponse, type NextRequest } from 'next/server';
import { revalidatePath } from 'next/cache';

import { getAdminSupabase } from '@/lib/supabase/admin';
import { requireApprovedOrganizer } from '@/lib/organizer-auth';
import {
  PayloadError,
  getOwnedEvent,
  organizerEventColumns,
  refreshEventDisplay,
  resolveVenueId,
  syncCohosts,
  validateEventPayload,
} from '@/lib/organizer-events';

function parseId(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// Edit. Only the owning organizer (events.organizer_id) may write; the
// ownership check is part of the query, not a separate trust step.
export async function PATCH(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const session = await requireApprovedOrganizer();
  if (!session.ok) return NextResponse.json({ error: session.error }, { status: session.status });
  const id = parseId((await ctx.params).id);
  if (!id) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  try {
    const admin = getAdminSupabase();
    const existing = await getOwnedEvent(admin, id, session.organizer.id);
    if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    const body = (await request.json()) as Record<string, unknown>;
    const validated = validateEventPayload({ ...body, repeat: null }, session.organizer, session.user.id);
    const venueId =
      'id' in validated.payload.venue && validated.payload.venue.id === existing.venue_id
        ? existing.venue_id
        : await resolveVenueId(admin, validated.payload.venue, {
            market: validated.market,
            categories: validated.payload.categories,
            userId: session.user.id,
          });

    const columns = organizerEventColumns(validated, session.organizer, venueId);
    // No new upload + keepImage → leave the current image alone.
    if (!validated.payload.imagePath && body.keepImage === true) columns.image_url = existing.image_url;

    // Editing an expired/canceled event back into the future revives it.
    const ended = new Date(validated.endIso ?? validated.startIso).getTime() < Date.now();
    const reviewStatus = existing.review_status === 'rejected' ? 'rejected' : ended ? 'expired' : 'approved';

    const { error } = await admin
      .from('events')
      .update({ ...columns, review_status: reviewStatus, last_verified_at: new Date().toISOString() })
      .eq('id', id)
      .eq('organizer_id', session.organizer.id);
    if (error) throw new Error(error.message);
    await syncCohosts(admin, id, validated.payload.cohostIds);

    const live = await refreshEventDisplay(admin, id);
    revalidatePath(`/event/${id}`);
    revalidatePath(`/organizer/${session.organizer.slug}`);
    return NextResponse.json({ id, live, scheduledFor: validated.publishIso });
  } catch (err) {
    if (err instanceof PayloadError) return NextResponse.json({ error: err.message }, { status: 400 });
    console.error('organizer event update failed', err);
    return NextResponse.json({ error: 'Something went wrong saving your event — try again.' }, { status: 500 });
  }
}

// Cancel (hide) or restore. Not a hard delete: the row and its metrics stay
// in the organizer's dashboard under "Canceled".
export async function DELETE(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const session = await requireApprovedOrganizer();
  if (!session.ok) return NextResponse.json({ error: session.error }, { status: session.status });
  const id = parseId((await ctx.params).id);
  if (!id) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const restore = new URL(request.url).searchParams.get('restore') === '1';
  try {
    const admin = getAdminSupabase();
    const existing = await getOwnedEvent(admin, id, session.organizer.id);
    if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    const ended = new Date(existing.end_time ?? existing.start_time).getTime() < Date.now();
    const { error } = await admin
      .from('events')
      .update({ review_status: restore ? (ended ? 'expired' : 'approved') : 'rejected' })
      .eq('id', id)
      .eq('organizer_id', session.organizer.id);
    if (error) throw new Error(error.message);

    const live = await refreshEventDisplay(admin, id);
    revalidatePath(`/event/${id}`);
    revalidatePath(`/organizer/${session.organizer.slug}`);
    return NextResponse.json({ id, live });
  } catch (err) {
    console.error('organizer event cancel failed', err);
    return NextResponse.json({ error: 'Something went wrong — try again.' }, { status: 500 });
  }
}
