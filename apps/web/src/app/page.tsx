import { DEFAULT_MARKET_SLUG } from '@offmap/shared';

import { fetchSections } from '@/components/home/fetch-sections';
import { HomeExperience } from '@/components/home/home-experience';
import { PullChain } from '@/components/home/pull-chain';
import { TakeTourLink } from '@/components/tour/tour-replay';
import { getServerSupabase } from '@/lib/supabase/server';

import styles from './page.module.css';

export const revalidate = 300;

export default async function HomePage() {
  const supabase = await getServerSupabase();
  // Always the default market — this is a Server Component with no access
  // to the client-only localStorage market preference (see market-context.tsx).
  // HomeExperience re-fetches client-side via fetchSections() if the
  // visitor picks a different one.
  const sections = await fetchSections(supabase, DEFAULT_MARKET_SLUG);

  return (
    <main className="container">
      <PullChain />
      <div className={styles.hero}>
        <h1 className={styles.heroTitle}>Off the map, in your city</h1>
        <p className={styles.heroSubtitle}>
          Niche exhibits and places around you — new art shows, unique museum exhibits, indie bookstores, artist debuts and more.
        </p>
        <div className={styles.heroTour}>
          <TakeTourLink />
        </div>
      </div>
      <HomeExperience sections={sections} />
    </main>
  );
}
