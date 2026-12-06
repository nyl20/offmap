import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

import { getServerSupabase } from '@/lib/supabase/server';

// auth.admin.deleteUser requires the service-role key, which must never
// reach a client bundle — this route is the only place that key is used.
// The caller is identified by their own session cookie (via
// getServerSupabase), not by a client-supplied id, so a signed-in user can
// only ever delete their own account.
export async function POST() {
  const userSupabase = await getServerSupabase();
  const { data } = await userSupabase.auth.getUser();
  if (!data.user) {
    return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) {
    return NextResponse.json({ error: 'Server missing SUPABASE_SERVICE_ROLE_KEY' }, { status: 500 });
  }

  const adminSupabase = createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Reproduced by hand: auth.admin.deleteUser() 500s ("Database error
  // deleting user") whenever this user has any reviews/venue_event_photos/
  // photo_likes/photo_comments/been_* rows, even though every one of those
  // tables is declared `on delete cascade` against auth.users (or against
  // profiles, which itself cascades from auth.users) — deleting them
  // explicitly first, then calling deleteUser() on the now-childless user,
  // succeeds every time. Most likely cause: those tables' AFTER
  // INSERT/UPDATE/DELETE triggers (recompute_rating_stats,
  // recompute_photo_like_count, trg_photos_recompute_community_image) firing
  // mid-cascade, inside the single transaction GoTrue wraps deleteUser in —
  // this repo has no raw Postgres access to confirm the exact underlying
  // constraint/trigger error, since GoTrue only ever surfaces the generic
  // message back to the client. Pre-clearing sidesteps whatever that
  // interaction is rather than depending on it.
  //
  // saved_events/saved_venues/profiles still cascade automatically — they
  // carry no triggers of this kind and deletion already worked fine for
  // accounts with only that kind of data.
  const userId = data.user.id;
  const precleanTables: { table: string; column: string }[] = [
    { table: 'content_reports', column: 'reporter_id' },
    { table: 'photo_likes', column: 'user_id' },
    { table: 'photo_comments', column: 'author_id' },
    { table: 'venue_event_photos', column: 'uploaded_by_user_id' },
    { table: 'reviews', column: 'author_id' },
    { table: 'been_venues', column: 'user_id' },
    { table: 'been_events', column: 'user_id' },
    // event_going has an AFTER DELETE trigger (recompute_going_count), same
    // reason as the rows above.
    { table: 'event_going', column: 'user_id' },
    // organizer_follows' AFTER DELETE trigger recounts follower_count.
    { table: 'organizer_follows', column: 'user_id' },
    { table: 'organizer_follows', column: 'organizer_id' },
  ];
  for (const { table, column } of precleanTables) {
    const { error: precleanError } = await adminSupabase.from(table).delete().eq(column, userId);
    if (precleanError) {
      return NextResponse.json({ error: `Failed clearing ${table}: ${precleanError.message}` }, { status: 500 });
    }
  }

  // Events this user posted as an organizer go with the account. Scraped
  // listings they merely claimed stay (organizer_id is set null by FK).
  const { error: eventsError } = await adminSupabase
    .from('events')
    .delete()
    .eq('organizer_id', userId)
    .eq('source_name', 'organizer');
  if (eventsError) {
    return NextResponse.json({ error: `Failed clearing events: ${eventsError.message}` }, { status: 500 });
  }

  const { error } = await adminSupabase.auth.admin.deleteUser(userId);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  await userSupabase.auth.signOut();
  return NextResponse.json({ ok: true });
}
