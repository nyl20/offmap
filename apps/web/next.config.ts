import type { NextConfig } from 'next';

// Only the 'user-photos' bucket is allowlisted — every other image on this
// site (scraped venue/event image_url) spans an unbounded set of source
// domains incompatible with remotePatterns, and intentionally stays on
// plain <img> (see place-card.tsx/detail-hero.tsx) rather than widening
// this pattern to match everything.
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseHostname = supabaseUrl ? new URL(supabaseUrl).hostname : undefined;

const nextConfig: NextConfig = {
  // @offmap/shared and @offmap/db ship raw .ts source (no build step —
  // package.json "main"/"types" point straight at src/index.ts), so Next
  // needs to be told to compile them itself rather than treating them like
  // pre-built node_modules.
  transpilePackages: ['@offmap/shared', '@offmap/db'],
  images: {
    remotePatterns: supabaseHostname
      ? [
          {
            protocol: 'https',
            hostname: supabaseHostname,
            pathname: '/storage/v1/object/public/user-photos/**',
          },
        ]
      : [],
  },
};

export default nextConfig;
