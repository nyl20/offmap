import type { FeedbackKind } from '@offmap/db';
import { SymbolView } from 'expo-symbols';

import { Palette } from '@/constants/theme';

export function KindIcon({ kind, size = 18, color }: { kind: FeedbackKind; size?: number; color?: string }) {
  return kind === 'bug' ? (
    <SymbolView
      name={{ ios: 'ladybug', android: 'bug_report', web: 'bug_report' }}
      size={size}
      tintColor={color ?? Palette.coral}
    />
  ) : (
    <SymbolView
      name={{ ios: 'lightbulb', android: 'lightbulb', web: 'lightbulb' }}
      size={size}
      tintColor={color ?? Palette.sunflowerGold}
    />
  );
}
