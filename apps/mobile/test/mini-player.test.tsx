import { StyleSheet } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import { MiniPlayer } from '@/components/player/MiniPlayer';
import { usePlayerStore } from '@/stores/usePlayerStore';

let mockReduceMotion = false;

jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/context/SettingsContext', () => ({
  useSettingsContext: () => ({ settings: { showLabels: true } }),
}));
jest.mock('react-native-reanimated', () => {
  const actual = jest.requireActual('react-native-reanimated');
  return {
    ...actual,
    __esModule: true,
    // The animated view under Jest drops CSS animation props; a plain one keeps them.
    default: { ...actual.default, View: jest.requireActual('react-native').View },
    useReducedMotion: () => mockReduceMotion,
  };
});

beforeEach(() => {
  usePlayerStore.setState({
    currentTrack: {
      id: 'a',
      title: 'Snowfall',
      artist: 'Night Band',
      album: 'Album',
      duration: 200,
      filePath: 'file:///a.mp3',
    },
  });
});

/** How long the row's fade takes, read from the view that carries it. */
async function fadeDuration() {
  await render(<MiniPlayer />);
  let view = screen.getByRole('button', { name: 'Open player, Snowfall' }).parent;
  while (view) {
    const style = StyleSheet.flatten(view.props.style) as { animationDuration?: number };
    if (style?.animationDuration !== undefined) return style.animationDuration;
    view = view.parent;
  }
}

it.each([
  [false, 200],
  [true, 0],
])('fades the player row in, unless motion is reduced (%s)', async (reduced, duration) => {
  mockReduceMotion = reduced;
  expect(await fadeDuration()).toBe(duration);
});
