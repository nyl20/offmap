import type { Metadata } from 'next';

import { SPLASH_LAST_ACTIVE_KEY, SPLASH_REPLAY_AFTER_MS } from '@offmap/shared';

import { PageTransitionProvider } from '@/components/layout/page-transition-provider';
import { SiteHeader } from '@/components/layout/site-header';
import { SubmissionCelebration } from '@/components/celebration/submission-celebration';
import { IntroSplash } from '@/components/splash/intro-splash';
import { SPLASH_PATTERNS } from '@/components/splash/splash-patterns';
import { SPLASH_DECISION_GLOBAL } from '@/components/splash/splash-state';
import { TourProvider } from '@/components/tour/tour-provider';
import { AuthProvider } from '@/lib/auth-context';
import { CategoryOrderProvider } from '@/lib/category-order';
import { MarketProvider } from '@/lib/market-context';

import './globals.css';

// Generic rather than market-specific: Next's Metadata export is computed
// server-side per request with no access to the client-only localStorage
// market preference (no cookie — the market switcher is deliberately
// client-only, see market-context.tsx), so this can't be made accurate to
// whichever market a returning visitor last picked.
export const metadata: Metadata = {
  title: 'OFFMAP — Niche exhibits & places near you',
  description: 'Niche exhibits and places around you — new art shows, unique museum exhibits, indie bookstores, artist debuts and more.',
};

// Sets data-theme before paint so a stored light-mode preference (see
// PullChain) doesn't flash dark on load.
const THEME_INIT_SCRIPT = `
  (function () {
    try {
      var stored = localStorage.getItem('offmap-theme');
      if (stored === 'light') document.documentElement.dataset.theme = 'light';
    } catch (e) {}
  })();
`;

// Decides, before paint, whether this load plays the splash: only when the
// site hasn't been in use for SPLASH_REPLAY_AFTER_MS (12h; see
// splash-state.ts). On a skip it sets data-splash-seen so the server-rendered
// black screen never flashes (see IntroSplash / globals.css). The decision
// is left on window for splash-state.ts, so the React side can't disagree
// with it after the timestamp is refreshed on load.
// Otherwise (the splash is about to play) it starts downloading the word
// patterns right away, during HTML parsing, instead of after hydration —
// returning visitors don't pay for that download.
const SPLASH_INIT_SCRIPT = `
  (function () {
    var play = true;
    try {
      var last = Number(localStorage.getItem(${JSON.stringify(SPLASH_LAST_ACTIVE_KEY)}));
      play = !(last > 0 && Date.now() - last < ${SPLASH_REPLAY_AFTER_MS});
    } catch (e) {}
    window[${JSON.stringify(SPLASH_DECISION_GLOBAL)}] = play;
    if (!play) {
      document.documentElement.dataset.splashSeen = 'true';
      return;
    }
    try {
      ${JSON.stringify(Object.values(SPLASH_PATTERNS))}.forEach(function (href) {
        var link = document.createElement('link');
        link.rel = 'preload';
        link.as = 'image';
        link.href = href;
        document.head.appendChild(link);
      });
    } catch (e) {}
  })();
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // suppressHydrationWarning is scoped to this element only (React doesn't
    // propagate it to children) — it's needed because THEME_INIT_SCRIPT and
    // SPLASH_INIT_SCRIPT set data- attributes on <html> before hydration, so
    // the client's <html> attributes intentionally differ from the
    // server-rendered markup.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: SPLASH_INIT_SCRIPT }} />
        {/* The server now renders the splash's black screen up front, and
            only JavaScript ever removes it — never trap a no-JS visitor. */}
        <noscript>
          <style>{'#intro-splash-root { display: none; }'}</style>
        </noscript>
      </head>
      <body>
        <IntroSplash />
        <AuthProvider>
          <CategoryOrderProvider>
            <MarketProvider>
              <PageTransitionProvider>
                <TourProvider>
                  <SiteHeader />
                  {children}
                  <SubmissionCelebration />
                </TourProvider>
              </PageTransitionProvider>
            </MarketProvider>
          </CategoryOrderProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
