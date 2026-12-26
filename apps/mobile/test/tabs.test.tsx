import { StyleSheet, Text } from 'react-native';
import { act, fireEvent } from '@testing-library/react-native';
import { renderRouter, screen } from 'expo-router/testing-library';
import { usePlayerStore } from '@/stores/usePlayerStore';

const mockYouTube = { supported: false };

jest.mock('@/modules/youtube-audio', () => ({
  get youtubeSupported() {
    return mockYouTube.supported;
  },
}));

jest.mock('@/context/SettingsContext', () => ({
  useSettingsContext: () => ({
    settings: { showLabels: true },
    loaded: true,
    update: jest.fn(),
  }),
}));

jest.mock('@/hooks/useInitialData', () => ({ useInitialData: () => {} }));
jest.mock('@/components/OfflineBanner', () => ({ OfflineBanner: () => null }));
jest.mock('@/components/ApkUpdateNotice', () => ({ ApkUpdateNotice: () => null }));
jest.mock('@/components/player/MiniPlayer', () => ({ MiniPlayer: () => null }));

function placeholder(name: string) {
  return function Placeholder() {
    return <Text>{`${name} screen`}</Text>;
  };
}

async function renderTabs() {
  const TabsLayout = jest.requireActual('../app/(tabs)/_layout').default;
  await renderRouter(
    {
      '(tabs)/_layout': TabsLayout,
      '(tabs)/(library)/index': placeholder('Library'),
      '(tabs)/search': placeholder('Search'),
      '(tabs)/radio': placeholder('Radio'),
      '(tabs)/playlists/index': placeholder('Playlists'),
    },
    { initialUrl: '/' }
  );
}

describe('tabs', () => {
  it('hides the Search tab on a phone that cannot run yt-dlp', async () => {
    mockYouTube.supported = false;
    await renderTabs();

    expect(screen.getByText('Library screen')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Library' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Playlists' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Radio' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Search' })).toBeNull();
  });

  it('marks the open tab as selected in the dock and moves it on press', async () => {
    mockYouTube.supported = false;
    await renderTabs();

    const library = screen.getByRole('tab', { name: 'Library' });
    const radio = screen.getByRole('tab', { name: 'Radio' });
    expect(library.props.accessibilityState).toEqual({ selected: true });
    expect(radio.props.accessibilityState).toEqual({ selected: false });

    await fireEvent.press(radio);

    expect(await screen.findByText('Radio screen')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Radio' }).props.accessibilityState).toEqual({
      selected: true,
    });
    expect(screen.getByRole('tab', { name: 'Library' }).props.accessibilityState).toEqual({
      selected: false,
    });
  });

  // Where things end up is React's own style, not something an animation has to reach.
  const styleOf = (id: string) => StyleSheet.flatten(screen.getByTestId(id).props.style);

  it('puts the selected squircle on the open tab', async () => {
    mockYouTube.supported = true;
    await renderTabs();
    await fireEvent(screen.getByRole('tab', { name: 'Library' }), 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 392, height: 64 } },
    });
    expect(styleOf('dock-slider').transform).toEqual([{ translateX: 0 }]);

    await fireEvent.press(screen.getByRole('tab', { name: 'Search' }));
    expect(styleOf('dock-slider').transform).toEqual([{ translateX: 95 * 3 }]);
  });

  it('makes room for the player row while there is a track', async () => {
    await renderTabs();
    expect(styleOf('dock-player').height).toBe(0);

    const track = {
      id: 'a',
      title: 'a',
      artist: '',
      album: '',
      duration: 1,
      filePath: 'file:///a',
    };
    await act(async () => usePlayerStore.getState().playFromList([track], 0));
    expect(styleOf('dock-player').height).toBe(64);

    await act(async () => usePlayerStore.getState().clearQueue());
    expect(styleOf('dock-player').height).toBe(0);
  });

  it("shows the Search tab on one that can, whatever the build's environment says", async () => {
    mockYouTube.supported = true;
    // What the EAS preview environment still sets, from when YouTube needed the server.
    process.env.EXPO_PUBLIC_FEATURE_YOUTUBE_SEARCH = 'false';
    await renderTabs();

    expect(screen.getByRole('tab', { name: 'Search' })).toBeTruthy();
  });
});
