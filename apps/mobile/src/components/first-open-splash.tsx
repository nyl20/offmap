import MaskedView from '@react-native-masked-view/masked-view';
import { Image } from 'expo-image';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, Keyframe, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { SPLASH_FINAL_FADE_MS, SPLASH_SWAP_COUNT, getSplashSwapDuration, getSplashWordForSwap } from '@offmap/shared';
import type { SplashWord } from '@offmap/shared';
import { useOnboardingStore } from '@/store/use-onboarding-store';

import { SPLASH_PATTERN_SOURCES } from './first-open-splash-patterns';

const LAST_SWAP_INDEX = SPLASH_SWAP_COUNT - 1;
const FINAL_HOLD_MS = 375; // 75% of the original 500ms — 25% faster overall.

// Word stage bounding box — sized for "community", the longest word. This
// is also the ticker window: wordStage below clips to exactly this height,
// and the reel travels exactly STAGE_H so each word fully clears it with
// no gap or overshoot.
const STAGE_W = 210;
const STAGE_H = 50;

// A continuous reel, not a fade: both words stay fully opaque the whole
// time, and wordStage's own overflow:hidden does the "disappearing" — the
// incoming word slides down from just above the window into place while
// the outgoing word keeps sliding down and out the bottom, like a
// price-ticker or slot-machine reel. Both keyframes share one easing so
// they move as a single rigid strip.
const scrollInKeyframe = new Keyframe({
  0: { transform: [{ translateY: -STAGE_H }] },
  100: { transform: [{ translateY: 0 }], easing: Easing.inOut(Easing.ease) },
});

const scrollOutKeyframe = new Keyframe({
  0: { transform: [{ translateY: 0 }] },
  100: { transform: [{ translateY: STAGE_H }], easing: Easing.inOut(Easing.ease) },
});

type ExitingWord = { key: number; word: SplashWord; durationMs: number };

export function FirstOpenSplash() {
  const hasSeenIntroSplash = useOnboardingStore((s) => s.hasSeenIntroSplash);
  const markIntroSplashSeen = useOnboardingStore((s) => s.markIntroSplashSeen);

  const [phase, setPhase] = useState<'playing' | 'finishing' | 'done'>('playing');
  const [swapIndex, setSwapIndex] = useState(0);
  const [exiting, setExiting] = useState<ExitingWord | null>(null);
  const overlayOpacity = useSharedValue(1);

  const handleFadeComplete = useCallback(() => {
    markIntroSplashSeen();
    setPhase('done');
  }, [markIntroSplashSeen]);

  const handleWordEntered = useCallback(() => {
    if (swapIndex < LAST_SWAP_INDEX) {
      // The exiting word must share the incoming word's duration, not its
      // own — see intro-splash.tsx (apps/web) for why: they're one
      // continuous reel motion starting at the same instant.
      setExiting({ key: swapIndex, word: getSplashWordForSwap(swapIndex), durationMs: getSplashSwapDuration(swapIndex + 1) });
      setSwapIndex((i) => i + 1);
    } else {
      setTimeout(() => setPhase('finishing'), FINAL_HOLD_MS);
    }
  }, [swapIndex]);

  useEffect(() => {
    if (phase !== 'finishing') return;
    overlayOpacity.value = withTiming(0, { duration: SPLASH_FINAL_FADE_MS, easing: Easing.out(Easing.ease) }, (finished) => {
      'worklet';
      if (finished) scheduleOnRN(handleFadeComplete);
    });
  }, [phase, overlayOpacity, handleFadeComplete]);

  const overlayAnimatedStyle = useAnimatedStyle(() => ({ opacity: overlayOpacity.value }));

  if (hasSeenIntroSplash || phase === 'done') return null;

  const currentWord = getSplashWordForSwap(swapIndex);
  const currentDuration = getSplashSwapDuration(swapIndex);

  return (
    <Animated.View style={[styles.overlay, overlayAnimatedStyle]}>
      <View style={styles.textRow}>
        <Text style={styles.touchText}>Touch</Text>
        <View style={styles.wordStage}>
          {exiting && (
            <Animated.View key={`out-${exiting.key}`} style={styles.wordLayer} entering={scrollOutKeyframe.duration(exiting.durationMs)}>
              <MaskedView style={styles.maskedView} maskElement={<Text style={styles.maskText}>{exiting.word}</Text>}>
                <Image source={SPLASH_PATTERN_SOURCES[exiting.word]} style={styles.patternImage} contentFit="cover" />
              </MaskedView>
            </Animated.View>
          )}
          <Animated.View
            key={`in-${swapIndex}`}
            style={styles.wordLayer}
            entering={scrollInKeyframe.duration(currentDuration).withCallback((finished) => {
              'worklet';
              if (finished) scheduleOnRN(handleWordEntered);
            })}
          >
            <MaskedView style={styles.maskedView} maskElement={<Text style={styles.maskText}>{currentWord}</Text>}>
              <Image source={SPLASH_PATTERN_SOURCES[currentWord]} style={styles.patternImage} contentFit="cover" />
            </MaskedView>
          </Animated.View>
        </View>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: '#000',
    alignItems: 'center',
    justifyContent: 'center',
    // Above AnimatedSplashOverlay's zIndex: 1000 so the word-cycle intro
    // paints over the brief native-splash crossfade on first launch.
    zIndex: 1001,
  },
  textRow: {
    flexDirection: 'row',
    // 'baseline' was tried first (matches apps/web), but wordStage is a
    // plain View with no real text content (the words are all
    // position:absolute) — RN falls back to treating its bottom edge as the
    // baseline, same issue web had, leaving each cycling word sitting well
    // above "Touch" instead of in line with it. 'center' avoids that
    // specific failure (there's no real baseline to fall back to in the
    // wrong direction), but hasn't been visually confirmed on a device —
    // check this when you run the dev-client build.
    alignItems: 'center',
    gap: 8,
  },
  touchText: {
    color: '#fff',
    fontSize: 28,
    fontWeight: '700',
  },
  wordStage: {
    width: STAGE_W,
    height: STAGE_H,
    overflow: 'hidden',
  },
  wordLayer: {
    ...StyleSheet.absoluteFill,
  },
  maskedView: {
    width: STAGE_W,
    height: STAGE_H,
  },
  patternImage: {
    width: STAGE_W,
    height: STAGE_H,
  },
  maskText: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: STAGE_W,
    height: STAGE_H,
    fontSize: 28,
    fontWeight: '800',
    textAlign: 'center',
    color: '#000',
  },
});
