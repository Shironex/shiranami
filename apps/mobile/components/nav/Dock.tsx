import { createContext, useContext, useEffect } from 'react';
import { View } from 'react-native';
import Animated, { cubicBezier, useReducedMotion } from 'react-native-reanimated';
import type { BottomTabBarProps } from 'expo-router/tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Scrim } from '@/components/art/Scrim';
import { BottomNav } from '@/components/nav/BottomNav';
import { MiniPlayer } from '@/components/player/MiniPlayer';
import { useSettingsContext } from '@/context/SettingsContext';
import {
  DOCK_BORDER,
  DOCK_PLAYER_HEIGHT,
  dockBottom,
  dockHeight,
  dockPlayerMode,
} from '@/lib/dock';
import { EASE_OUT_QUART, colors } from '@/lib/theme';
import { usePlayerStore } from '@/stores/usePlayerStore';

/** Rows fade out behind the dock instead of being cut by its edge. */
const FADE = [
  { at: 0, color: colors.background, opacity: 0 },
  { at: 1, color: colors.background, opacity: 1 },
] as const;
const FADE_ABOVE = 72;
/** Fixed, with plain color below it: the gradient does not redraw when its box is resized. */
const FADE_HEIGHT = 98;

/** The dock grows and shrinks over 200 ms when the player row comes and goes. */
const RESIZE_MS = 200;
const RESIZE_EASING = cubicBezier(...EASE_OUT_QUART);

/** Height the dock covers at the bottom of a tab screen, set by the tabs layout. */
const DockHeightContext = createContext(0);
export const DockHeightProvider = DockHeightContext.Provider;

/** Bottom padding a tab screen's list needs so its last row clears the dock. */
export function useDockInset(): number {
  return useContext(DockHeightContext) + 12;
}

/**
 * The fused dock: the mini player and the tabs as one rounded panel floating
 * above the system navigation, with the same radius as the window header.
 */
export function Dock({
  onHeight,
  ...props
}: BottomTabBarProps & { onHeight: (height: number) => void }) {
  const insets = useSafeAreaInsets();
  const { settings } = useSettingsContext();
  const hasPlayer = usePlayerStore(s => dockPlayerMode(s.currentTrack) !== 'none');
  const reduceMotion = useReducedMotion();

  // The height it ends at, not every step on the way there.
  const height = dockHeight(insets.bottom, settings.showLabels, hasPlayer);
  useEffect(() => onHeight(height), [height, onHeight]);

  return (
    <View
      pointerEvents="box-none"
      className="absolute bottom-0 left-0 right-0 px-2.5"
      style={{ paddingBottom: dockBottom(insets.bottom) }}
    >
      <View
        pointerEvents="none"
        className="absolute left-0 right-0"
        style={{ top: -FADE_ABOVE, bottom: 0 }}
      >
        <View style={{ height: FADE_HEIGHT }}>
          <Scrim stops={FADE} />
        </View>
        <View className="flex-1 bg-background" />
      </View>
      <View
        style={{
          overflow: 'hidden',
          borderRadius: 26,
          borderWidth: DOCK_BORDER,
          borderColor: 'rgba(255,255,255,0.075)',
          backgroundColor: colors.dock,
          boxShadow: '0 22px 44px -14px rgba(0,0,4,0.95)',
        }}
      >
        {/* Only this row changes size, so the tabs below it always keep their place.
            A layout animation on the whole panel cut them off while it grew, and for
            good when Reanimated dropped its last frame. This one ends at React's value. */}
        <Animated.View
          testID="dock-player"
          style={{
            height: hasPlayer ? DOCK_PLAYER_HEIGHT : 0,
            overflow: 'hidden',
            transitionProperty: 'height',
            transitionDuration: reduceMotion ? 0 : RESIZE_MS,
            transitionTimingFunction: RESIZE_EASING,
          }}
        >
          <MiniPlayer />
        </Animated.View>
        <BottomNav {...props} />
      </View>
    </View>
  );
}
