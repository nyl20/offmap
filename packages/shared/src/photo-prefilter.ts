// Cheap, synchronous, client-side pre-filter run on a user-selected photo
// before upload — in the spirit of isIrrelevantImageUrl's dimension check
// (data/ingestion/scrapers/utils.js), adapted for locally-decoded bytes
// instead of a remote URL probe. This is the "automated pre-filter" half of
// reviews/photos' auto-publish-and-moderate-reactively approach (see
// supabase/migrations_archive/20261201000000_add_reviews_and_photos.sql) — it
// blocks an upload before any Storage/DB write happens, but it is not a
// security boundary: the Storage bucket's own file_size_limit/
// allowed_mime_types and Storage RLS are the real backstops.
//
// Deliberately NOT ported from isIrrelevantImageUrl: its filename-keyword
// check (logo|icon|favicon|...) — a camera photo's filename (IMG_4821.jpg)
// carries no signal the way a scraped asset's URL does. Perceptual-hash
// dedup / screenshot detection is out of scope for v1; the report path
// (content_reports) covers that reactively instead.

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

// Caps a single upload action (one "add photos" picker round-trip) rather
// than a venue/event's total photo count — otherwise-unbounded multi-select
// is the one part of this feature that's a real spam/resource vector: N
// files all running HEIC decode + resize/compress + a Storage write +
// insertPhoto in one go. 10 is a guess with no empirical basis (same
// caveat as the report threshold and bucket size cap in
// supabase/migrations_archive/20261201000000_add_reviews_and_photos.sql) — plenty
// for "share a few pics from tonight," not enough to be a meaningful dump.
export const MAX_PHOTOS_PER_UPLOAD = 10;

// Below this, a file is almost certainly corrupt or an empty placeholder —
// a real photo, even compressed, won't be this small.
const MIN_FILE_SIZE_BYTES = 10 * 1024;

// Rejects only when BOTH edges are below this — a deliberately narrow,
// near-zero-false-positive check, same posture as isIrrelevantImageUrl's
// own dimension floor. A legitimate portrait or landscape crop can be
// narrow on one edge; a logo/icon/favicon is small on both.
const MIN_DIMENSION_PX = 200;

export type PhotoPrefilterInput = {
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
};

export type PhotoPrefilterResult = { ok: true } | { ok: false; reason: string };

export function prefilterPhoto(input: PhotoPrefilterInput): PhotoPrefilterResult {
  if (!ALLOWED_MIME_TYPES.has(input.mimeType)) {
    return { ok: false, reason: 'Unsupported image type — use JPEG, PNG, or WEBP.' };
  }
  if (input.sizeBytes < MIN_FILE_SIZE_BYTES) {
    return { ok: false, reason: 'This image looks corrupted or empty — try a different photo.' };
  }
  if (input.width < MIN_DIMENSION_PX && input.height < MIN_DIMENSION_PX) {
    return { ok: false, reason: 'This image is too small — try a higher-resolution photo.' };
  }
  return { ok: true };
}
