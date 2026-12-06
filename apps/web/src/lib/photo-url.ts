// Public URL for a path in the user-photos bucket. Kept out of
// upload-photo.ts ('use client') so server components can call it too.
export function publicPhotoUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  return `${(process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').replace(/\/$/, '')}/storage/v1/object/public/user-photos/${path}`;
}
