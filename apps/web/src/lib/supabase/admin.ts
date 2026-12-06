import 'server-only';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// Service-role client: bypasses RLS. Server-only (route handlers / server
// components), and only after the caller's identity has been established
// from their own session cookie — never from a client-supplied id.
export function getAdminSupabase(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) {
    throw new Error('Server missing SUPABASE_SERVICE_ROLE_KEY');
  }
  return createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
