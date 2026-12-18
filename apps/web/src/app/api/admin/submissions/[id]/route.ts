import { NextResponse, type NextRequest } from 'next/server';
import { revalidatePath } from 'next/cache';
import { isCurrentUserAdmin, reviewSubmission, type CommunitySubmissionRow } from '@offmap/db';
import { CATEGORY_IDS, buildEventSearchText, getMarket, normalizeEventTitle, subcategoriesForCategories } from '@offmap/shared';
import type { SupabaseClient } from '@supabase/supabase-js';

import { getAdminSupabase } from '@/lib/supabase/admin';
import { getServerSupabase } from '@/lib/supabase/server';
import { geocodeVenueAddress } from '@/lib/organizer-events';

// Admin review of one community submission (/admin/submissions).
//
//   approve  → creates (or fills) the venue / event from the reviewed fields,
//              credits the submitter, status 'promoted'
//   link     → points the submission at an existing venue: 'duplicate'
//              (already on the map, no credit) or, with credit: true,
//              'promoted' (their info filled a hidden listing)
//   reject   → 'discarded', note required
//
// Identity + admin check come from the session cookie; writes to venues/
// events/photos use the service role (no client write policies there). The
// status change itself goes through admin_review_submission() with the
// admin's own session, so reviewed_by is the real reviewer.

type ReviewedFields = {
  name: string;
  description: string | null;
  address: string;
  addressLine: string | null;
  city: string | null;
  region: string | null;
  postalCode: string | null;
  lat: number | null;
  lng: number | null;
  neighborhood: string | null;
  market: string | null;
  websiteUrl: string | null;
  phone: string | null;
  openingHours: string | null;
  categories: string[];
  subCategories: string[];
  isHostOnly: boolean;
  image: { source: 'submitter_photo' | 'website' | 'logo'; url: string; storagePath?: string | null } | null;
  // Events
  venueName?: string | null;
  venueId?: number | null;
};

type Body =
  | { action: 'approve'; fields: ReviewedFields; note?: string | null }
  | { action: 'link'; venueId: number; credit?: boolean; note?: string | null }
  | { action: 'reject'; note: string };

class InputError extends Error {}

const str = (v: unknown, max = 2000) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

function cleanFields(raw: ReviewedFields): ReviewedFields {
  const categories = (Array.isArray(raw.categories) ? raw.categories : []).filter((c): c is string =>
    (CATEGORY_IDS as readonly string[]).includes(c)
  );
  if (!str(raw.name, 200)) throw new InputError('Name is required.');
  if (!categories.length) throw new InputError('Pick at least one category — a place without one never shows on the map.');
  return {
    ...raw,
    name: str(raw.name, 200)!,
    description: str(raw.description, 2000),
    address: str(raw.address, 300) ?? '',
    websiteUrl: str(raw.websiteUrl, 500),
    phone: str(raw.phone, 40),
    openingHours: str(raw.openingHours, 300),
    categories: categories.slice(0, 3),
    // Drop subcategories of categories the reviewer deselected ('Exhibit'
    // without Visual Arts & Museums).
    subCategories: subcategoriesForCategories(
      categories.slice(0, 3),
      (Array.isArray(raw.subCategories) ? raw.subCategories : []).filter((s) => typeof s === 'string')
    ).slice(0, 8),
    lat: typeof raw.lat === 'number' ? raw.lat : null,
    lng: typeof raw.lng === 'number' ? raw.lng : null,
  };
}

// Geocodes when the checks didn't run (or the admin edited the address).
async function locate(f: ReviewedFields) {
  const market = getMarket(f.market ?? 'nyc') ?? getMarket('nyc')!;
  if (f.lat != null && f.lng != null && f.addressLine && f.city) {
    return {
      market,
      lat: f.lat,
      lng: f.lng,
      addressLine: f.addressLine,
      city: f.city,
      region: f.region,
      postal: f.postalCode,
      formatted: f.address || [f.addressLine, f.city, [f.region, f.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', '),
    };
  }
  const geo = await geocodeVenueAddress(f.address, market);
  if (!geo || !geo.addressLine || !geo.city) throw new InputError('Couldn’t geocode that address — fix it and try again.');
  return { market, ...geo };
}

async function upsertPlace(admin: SupabaseClient, f: ReviewedFields, s: CommunitySubmissionRow, isEventVenue: boolean) {
  const loc = await locate(f);
  const name = isEventVenue ? (str(f.venueName, 200) ?? loc.addressLine) : f.name;
  const websiteImage = f.image && f.image.source !== 'submitter_photo' ? f.image.url : null;

  const { data, error } = await admin.rpc('upsert_venue', {
    p_name: name,
    p_address: loc.formatted,
    p_address_line: loc.addressLine,
    p_city: loc.city,
    p_region: loc.region,
    p_postal_code: loc.postal,
    p_country: 'US',
    p_normalized_venue_name: normalizeEventTitle(name),
    p_venue_opening_hours: isEventVenue ? null : f.openingHours,
    p_categories: f.categories,
    p_sub_categories: f.subCategories,
    p_lat: loc.lat,
    p_lng: loc.lng,
    p_geocode_provider: 'mapbox',
    p_geocode_confidence: 1.0,
    p_submitted_by_user_id: s.submitted_by_user_id,
    p_website_url: isEventVenue ? null : f.websiteUrl,
    p_image_url: isEventVenue ? null : websiteImage,
    p_description: isEventVenue ? null : f.description,
    p_market: loc.market.slug,
  });
  if (error) throw new Error(`upsert_venue failed: ${error.message}`);
  const venueId = data as number;

  if (!isEventVenue) {
    // upsert_venue never overwrites a set field, so a pre-existing row (same
    // name + address) keeps its values; the reviewed categories and place
    // role are a human decision and do win.
    const { data: current } = await admin
      .from('venues')
      .select('phone, neighborhood, description, image_url, website_url, venue_opening_hours')
      .eq('id', venueId)
      .single();
    const patch: Record<string, unknown> = {
      categories: f.categories,
      sub_categories: f.subCategories,
      primary_category: f.categories[0],
      categories_locked: true,
      categories_source: 'manual',
      categories_reviewed_at: new Date().toISOString(),
      is_host_only: f.isHostOnly,
      host_only_locked: true,
      is_permanent: !f.isHostOnly,
      permanence_source: f.isHostOnly ? null : 'curated',
    };
    if (!current?.phone && f.phone) patch.phone = f.phone;
    if (!current?.neighborhood && f.neighborhood) patch.neighborhood = f.neighborhood;
    if (!current?.description && f.description) patch.description = f.description;
    if (!current?.website_url && f.websiteUrl) patch.website_url = f.websiteUrl;
    if (!current?.venue_opening_hours && f.openingHours) patch.venue_opening_hours = f.openingHours;
    if (websiteImage) patch.image_url = websiteImage;
    const { error: upErr } = await admin.from('venues').update(patch).eq('id', venueId);
    if (upErr) throw new Error(`venue update failed: ${upErr.message}`);
  }
  return venueId;
}

// The submitter's own photo becomes a community photo on the listing,
// credited to them (the lightbox shows the uploader), via the same table
// and trigger user uploads use. Storage path must follow
// {venue|event}/{id}/{uploader}/{file} so the owner can delete it later.
async function attachSubmitterPhoto(
  admin: SupabaseClient,
  s: CommunitySubmissionRow,
  target: { venueId?: number; eventId?: number }
) {
  if (!s.image_storage_path || !s.submitted_by_user_id) return;
  const ext = s.image_storage_path.split('.').pop() ?? 'jpg';
  const dest = target.venueId
    ? `venue/${target.venueId}/${s.submitted_by_user_id}/${crypto.randomUUID()}.${ext}`
    : `event/${target.eventId}/${s.submitted_by_user_id}/${crypto.randomUUID()}.${ext}`;
  const { error: copyErr } = await admin.storage.from('user-photos').copy(s.image_storage_path, dest);
  if (copyErr) throw new Error(`photo copy failed: ${copyErr.message}`);
  const { error } = await admin.from('venue_event_photos').insert({
    venue_id: target.venueId ?? null,
    event_id: target.eventId ?? null,
    uploaded_by_user_id: s.submitted_by_user_id,
    storage_path: dest,
  });
  if (error) throw new Error(`photo insert failed: ${error.message}`);
}

async function createEvent(admin: SupabaseClient, f: ReviewedFields, s: CommunitySubmissionRow, venueId: number) {
  const market = getMarket(f.market ?? 'nyc') ?? getMarket('nyc')!;
  // source_url is unique across events; the submitted link may already be
  // some other listing's page (a venue calendar), so fall back to our own key.
  let sourceUrl = s.link;
  const { data: taken } = await admin.from('events').select('id').eq('source_url', sourceUrl).limit(1);
  if (taken?.length) sourceUrl = `offmap-community:${s.id}`;
  const now = new Date().toISOString();
  const isFree = /\bfree\b/i.test(s.price_text ?? '');
  const { data, error } = await admin
    .from('events')
    .insert({
      venue_id: venueId,
      title: f.name,
      normalized_title: normalizeEventTitle(f.name),
      description: f.description,
      category: f.categories[0],
      categories: f.categories,
      sub_categories: f.subCategories,
      tags: [],
      search_text: buildEventSearchText(f.name, f.description, f.subCategories),
      start_time: s.start_time,
      timezone: market.timezone,
      price_text: isFree ? null : s.price_text,
      is_free: isFree,
      ticket_url: s.link,
      image_url: f.image && f.image.source !== 'submitter_photo' ? f.image.url : null,
      source_url: sourceUrl,
      source_name: 'community',
      source_fetched_at: now,
      last_verified_at: now,
      review_status: 'approved',
      submitted_by_user_id: s.submitted_by_user_id,
    })
    .select('id')
    .single();
  if (error) throw new Error(`Creating event failed: ${error.message}`);
  return data.id as number;
}

export async function POST(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const supabase = await getServerSupabase();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  if (!(await isCurrentUserAdmin(supabase))) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const id = Number((await ctx.params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const admin = getAdminSupabase();
  const { data: row, error: rowErr } = await admin.from('community_submissions').select('*').eq('id', id).maybeSingle();
  if (rowErr) return NextResponse.json({ error: rowErr.message }, { status: 500 });
  if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const s = row as CommunitySubmissionRow;

  try {
    const body = (await request.json()) as Body;

    if (body.action === 'reject') {
      const note = str(body.note, 1000);
      if (!note) throw new InputError('Add a note saying why.');
      await reviewSubmission(supabase, { id, status: 'discarded', note });
      return NextResponse.json({ ok: true, status: 'discarded' });
    }

    if (body.action === 'link') {
      const venueId = Number(body.venueId);
      const { data: v } = await admin.from('venues').select('id, description, website_url, image_url').eq('id', venueId).maybeSingle();
      if (!v) throw new InputError('That venue doesn’t exist.');
      if (body.credit) {
        // Their info completes a listing we had but couldn't show.
        const proposed = s.review_data?.proposed;
        const patch: Record<string, unknown> = {};
        if (!v.description && (s.description || proposed?.description)) patch.description = s.description ?? proposed?.description;
        if (!v.website_url && proposed?.websiteUrl) patch.website_url = proposed.websiteUrl;
        const site = proposed?.images.find((i) => i.source === 'website');
        if (!v.image_url && site) patch.image_url = site.url;
        if (Object.keys(patch).length) await admin.from('venues').update(patch).eq('id', venueId);
        if (!v.image_url && !site) await attachSubmitterPhoto(admin, s, { venueId });
      }
      await reviewSubmission(supabase, { id, status: body.credit ? 'promoted' : 'duplicate', venueId, note: str(body.note, 1000) });
      revalidatePath(`/venue/${venueId}`);
      return NextResponse.json({ ok: true, status: body.credit ? 'promoted' : 'duplicate', venueId });
    }

    if (body.action === 'approve') {
      if (s.status !== 'pending') throw new InputError(`Already ${s.status}.`);
      const f = cleanFields(body.fields);
      if (s.kind === 'place') {
        const venueId = await upsertPlace(admin, f, s, false);
        if (f.image?.source === 'submitter_photo') await attachSubmitterPhoto(admin, s, { venueId });
        await reviewSubmission(supabase, { id, status: 'promoted', venueId, note: str(body.note, 1000) });
        revalidatePath(`/venue/${venueId}`);
        return NextResponse.json({ ok: true, status: 'promoted', venueId });
      }

      if (!s.start_time) throw new InputError('This event has no start time.');
      const venueId = f.venueId ?? (await upsertPlace(admin, f, s, true));
      const eventId = await createEvent(admin, f, s, venueId);
      if (f.image?.source === 'submitter_photo') await attachSubmitterPhoto(admin, s, { eventId });
      await reviewSubmission(supabase, { id, status: 'promoted', eventId, note: str(body.note, 1000) });
      revalidatePath(`/event/${eventId}`);
      return NextResponse.json({ ok: true, status: 'promoted', eventId, venueId });
    }

    throw new InputError('Unknown action.');
  } catch (err) {
    if (err instanceof InputError) return NextResponse.json({ error: err.message }, { status: 400 });
    console.error('submission review failed', err);
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Failed' }, { status: 500 });
  }
}
