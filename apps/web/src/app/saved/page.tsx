import { redirect } from 'next/navigation';

import { SavedExperience } from '@/components/saved/saved-experience';
import { getServerSupabase } from '@/lib/supabase/server';

export default async function SavedPage() {
  const supabase = await getServerSupabase();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect('/sign-in?next=/saved');

  // The hero (title, ledger, "Plot a route") lives in SavedExperience — it
  // needs the loaded counts and the route-picking state.
  return (
    <main className="container">
      <SavedExperience />
    </main>
  );
}
