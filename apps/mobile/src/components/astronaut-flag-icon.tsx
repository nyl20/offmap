import { Circle, Line, Polygon, Rect, Svg } from 'react-native-svg';

// Same path data as apps/web/src/components/ui/icons/astronaut-flag-icon.tsx
// — keep the two in sync by hand if this changes. No icon library has
// anything resembling "astronaut planting a flag" (checked expo-symbols'
// SF Symbol/Material names, used everywhere else in this app), so this is
// custom artwork rendered via react-native-svg — the only way to show
// arbitrary vector artwork natively here, since expo-image can't rasterize
// SVG.
//
// Simplified to a handful of bold strokes (no separate legs/second arm):
// testing at the actual button size (16-20px, next to the heart icon)
// showed finer detail disappearing entirely.

type AstronautFlagIconProps = {
  size?: number;
  color?: string;
};

export function AstronautFlagIcon({ size = 16, color = '#fff' }: AstronautFlagIconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 256 256" fill="none">
      <Circle cx="92" cy="80" r="42" stroke={color} strokeWidth={20} />
      <Rect x="56" y="126" width="72" height="78" rx="32" stroke={color} strokeWidth={20} />
      <Line x1="150" y1="134" x2="188" y2="78" stroke={color} strokeWidth={20} strokeLinecap="round" />
      <Line x1="188" y1="78" x2="188" y2="32" stroke={color} strokeWidth={20} strokeLinecap="round" />
      <Polygon points="188,30 232,46 188,62" fill={color} />
    </Svg>
  );
}
