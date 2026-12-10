import type { Metadata } from 'next';

import { PageTransitionProvider } from '@/components/layout/page-transition-provider';
import { SiteHeader } from '@/components/layout/site-header';
import { IntroSplash } from '@/components/splash/intro-splash';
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

// Sets data-splash-seen before paint so a visitor who already played the
// splash this session never gets a flash of it on a plain refresh (see
// IntroSplash / globals.css). sessionStorage, not localStorage — cleared
// when the tab/browser closes, so a fresh open replays the splash.
const SPLASH_INIT_SCRIPT = `
  (function () {
    try {
      if (sessionStorage.getItem('offmap-intro-splash-seen') === 'true') {
        document.documentElement.dataset.splashSeen = 'true';
      }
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
                </TourProvider>
              </PageTransitionProvider>
            </MarketProvider>
          </CategoryOrderProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
