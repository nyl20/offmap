import { NextResponse, type NextRequest } from 'next/server';
import type { EmailOtpType } from '@supabase/supabase-js';

import { getServerSupabase } from '@/lib/supabase/server';

// Receives the ?code= redirect from signInWithOAuth (Google/Facebook) and
// from the confirmation / password-reset links Supabase emails. Exchanging
// the code here (server-side) is what actually writes the session cookie —
// getServerSupabase()'s setAll can write cookies here because a Route
// Handler has a real response to attach Set-Cookie headers to, unlike a
// Server Component.
//
// Two link shapes are accepted:
//   ?code=…                      PKCE (Supabase's default email templates). Only
//                                works in the browser that requested the email,
//                                since the code verifier lives in its cookies.
//   ?token_hash=…&type=recovery  If the Supabase email template is changed to
//                                link here directly; works in any browser.
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const code = searchParams.get('code');
  const tokenHash = searchParams.get('token_hash');
  const type = searchParams.get('type') as EmailOtpType | null;
  const rawNext = searchParams.get('next') ?? '/';
  // Only same-site paths — never let ?next= bounce someone off-site.
  const next = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/';

  const supabase = await getServerSupabase();
  let ok = false;
  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    ok = !error;
  } else if (tokenHash && type) {
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
    ok = !error;
  }

  if (ok) {
    // A token_hash recovery link may not carry ?next=, but should still
    // land on the set-a-new-password screen.
    return NextResponse.redirect(`${origin}${type === 'recovery' ? '/reset-password' : next}`);
  }

  const isReset = type === 'recovery' || next.startsWith('/reset-password');
  return NextResponse.redirect(`${origin}/sign-in?error=${isReset ? 'reset' : 'auth'}`);
}
