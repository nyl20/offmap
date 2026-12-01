import { DarkTheme, Stack, ThemeProvider } from 'expo-router';
import { QueryClientProvider } from '@tanstack/react-query';

import { AnimatedSplashOverlay } from '@/components/animated-icon';
import { FirstOpenSplash } from '@/components/first-open-splash';
import { Palette } from '@/constants/theme';
import { AuthProvider } from '@/lib/auth-context';
import { queryClient } from '@/lib/query-client';

const offmapDarkTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: Palette.deepNavy,
    border: Palette.glassStrong,
    card: Palette.deepNavy,
    notification: Palette.sunflowerGold,
    primary: Palette.sunflowerGold,
    text: Palette.mintCream,
  },
};

export default function RootLayout() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ThemeProvider value={offmapDarkTheme}>
          <AnimatedSplashOverlay />
          <FirstOpenSplash />
          <Stack>
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen name="event/[id]" options={{ title: 'Event' }} />
            <Stack.Screen name="profile" options={{ title: 'Profile' }} />
            <Stack.Screen name="suggest" options={{ title: 'Suggest an event' }} />
            <Stack.Screen name="feedback/index" options={{ title: 'Feature requests & bugs' }} />
            <Stack.Screen name="feedback/[id]" options={{ title: 'Feedback' }} />
            <Stack.Screen name="feedback/new" options={{ title: 'Share feedback' }} />
            <Stack.Screen name="sign-in" options={{ title: 'Sign in', presentation: 'modal' }} />
          </Stack>
        </ThemeProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}
