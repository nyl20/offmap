import { SymbolView } from 'expo-symbols';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Palette } from '@/constants/theme';

type StarRatingProps = {
  value: number;
  onChange?: (value: number) => void;
  size?: number;
  label?: string;
};

// Whole-star display only, same simplification as the web StarRating
// (apps/web/src/components/reviews/star-rating.tsx) — no half-star fill.
export function StarRating({ value, onChange, size = 16, label }: StarRatingProps) {
  const interactive = Boolean(onChange);
  const filledCount = Math.round(value);

  return (
    <View style={styles.row}>
      {[1, 2, 3, 4, 5].map((star) => {
        const filled = star <= filledCount;
        return (
          <Pressable
            key={star}
            disabled={!interactive}
            accessibilityLabel={`${star} star${star === 1 ? '' : 's'}`}
            onPress={() => onChange?.(star)}
            style={styles.star}
          >
            <SymbolView
              name={{ ios: filled ? 'star.fill' : 'star', web: 'star' }}
              size={size}
              tintColor={filled ? Palette.sunflowerGold : Palette.powderBlue}
            />
          </Pressable>
        );
      })}
      {label ? <ThemedText style={styles.label}>{label}</ThemedText> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  star: {
    padding: 2,
  },
  label: {
    marginLeft: 6,
    fontSize: 12.5,
    fontWeight: '600',
  },
});
