// Custom icon — no icon library has anything resembling "astronaut planting
// a flag" (checked @phosphor-icons/react, which every other icon in this app
// comes from). Hand-drawn from simple primitives (circle/rect/line/polygon)
// rather than freehand bezier path data, on the same 256x256 viewBox
// Phosphor icons use, so it sizes consistently as a sibling of e.g. HeartIcon.
// Same shapes are mirrored in apps/mobile's react-native-svg version — keep
// the two in sync by hand if this changes.
//
// Unlike HeartIcon's fill/regular weight toggle, this only has one visual
// style (outline) — a hand-drawn multi-shape pictograph doesn't have a
// natural "filled" counterpart the way a single heart silhouette does.
// BeenButton conveys the marked/unmarked state via color alone instead.

type AstronautFlagIconProps = {
  size?: number;
  className?: string;
};

export function AstronautFlagIcon({ size = 16, className }: AstronautFlagIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 256 256"
      fill="none"
      stroke="currentColor"
      strokeWidth={20}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {/* helmet + suit body — legs/second arm dropped: at the 16-20px this
          renders at (next to the heart icon), fine detail disappeared
          entirely in testing, so this keeps only what still reads as a
          figure once reduced to a handful of bold strokes. */}
      <circle cx="92" cy="80" r="42" />
      <rect x="56" y="126" width="72" height="78" rx="32" />
      {/* raised arm + flagpole */}
      <line x1="150" y1="134" x2="188" y2="78" />
      <line x1="188" y1="78" x2="188" y2="32" />
      {/* flag */}
      <polygon points="188,30 232,46 188,62" fill="currentColor" stroke="none" />
    </svg>
  );
}
