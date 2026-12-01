// A venue/event's displayable image: its own scraper-sourced image_url
// always wins when present; community_image_path (a bucket-relative
// Storage path, kept current by a trigger — see
// supabase/migrations_archive/20261201000000_add_reviews_and_photos.sql) is the
// fallback once someone uploads a photo. Takes supabaseUrl explicitly
// rather than reading it from env — this package is used by both apps/web
// (NEXT_PUBLIC_SUPABASE_URL) and apps/mobile (a different env mechanism
// entirely, see apps/mobile/src/lib/supabase.ts), so staying
// environment-agnostic here keeps this function usable from either.

export type DisplayImageSource = {
  image_url: string | null;
  community_image_path: string | null;
};

const USER_PHOTOS_BUCKET = 'user-photos';

export function resolveDisplayImageUrl(
  row: DisplayImageSource | null | undefined,
  supabaseUrl: string
): string | null {
  if (!row) return null;
  if (row.image_url) return row.image_url;
  if (row.community_image_path) {
    return `${supabaseUrl.replace(/\/$/, '')}/storage/v1/object/public/${USER_PHOTOS_BUCKET}/${row.community_image_path}`;
  }
  return null;
}
