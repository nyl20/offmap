import { getVenues } from '@offmap/db';
import { DEFAULT_MARKET_SLUG } from '@offmap/shared';

import { DiscoverExperience } from '@/components/discover/discover-experience';
import { getServerSupabase } from '@/lib/supabase/server';

import styles from './page.module.css';

export const revalidate = 300;

export default async function DiscoverPage() {
  const supabase = await getServerSupabase();
  // Always the default market — this is a Server Component with no access
  // to the client-only localStorage market preference (see market-context.tsx).
  // DiscoverExperience re-fetches client-side if the visitor picks a
  // different one. Explicit, not omitted: getVenues only filters by market
  // when one is passed, so omitting it here would return every market's
  // venues mixed together.
  const venues = await getVenues(supabase, { onlyGeocoded: true, market: DEFAULT_MARKET_SLUG });

  return (
    <div className={styles.wrap}>
      <DiscoverExperience venues={venues} />
    </div>
  );
}
