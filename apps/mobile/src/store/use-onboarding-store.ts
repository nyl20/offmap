import { create } from 'zustand';

type OnboardingState = {
  hasSeenIntroSplash: boolean;
  markIntroSplashSeen: () => void;
};

// Plain in-memory state, deliberately not persisted: this resets on every
// cold start (fresh app open replays the splash) but survives
// backgrounding/foregrounding within the same process lifetime (a brief
// revisit doesn't replay it), matching web's sessionStorage behavior
// without needing on-device storage at all.
export const useOnboardingStore = create<OnboardingState>((set) => ({
  hasSeenIntroSplash: false,
  markIntroSplashSeen: () => set({ hasSeenIntroSplash: true }),
}));
