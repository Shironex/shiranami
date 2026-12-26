import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import SearchScreen from '@/app/(tabs)/search';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { useYouTubeSaveStore } from '@/stores/useYouTubeSaveStore';
import { VIDEO, makeSave } from './support/youtube-audio';

const mockNative = { search: jest.fn(), openStream: jest.fn(), forget: jest.fn() };

jest.mock('@/modules/youtube-audio', () => ({
  ...jest.requireActual('@/modules/youtube-audio'),
  searchVideos: (query: string) => mockNative.search(query),
  openStream: (id: string) => mockNative.openStream(id),
  forgetSave: async (id: string) => mockNative.forget(id),
}));
jest.mock('@/lib/youtube-suggest', () => ({ suggestSearches: async () => [] }));
jest.mock('@/hooks/useYtDlp', () => ({ useYtDlpCheck: () => undefined }));
jest.mock('@/lib/playback-service', () => ({ requestNotificationsOnce: () => undefined }));
jest.mock('@/context/SettingsContext', () => ({
  useSettingsContext: () => ({ settings: { placeholderArt: 'kanji' } }),
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn() }),
  useIsFocused: () => true,
}));
jest.mock('@/components/window/WindowHeader', () => ({
  WindowHeader: () => null,
  useWindowInset: () => 0,
  useWindowScroll: () => ({ scrollY: { value: 0 } }),
}));
jest.mock('@/components/nav/Dock', () => ({ useDockInset: () => 0 }));

const initialPlayer = usePlayerStore.getState();

beforeEach(() => {
  usePlayerStore.setState(initialPlayer, true);
  useYouTubeSaveStore.setState({ saves: [] });
  mockNative.search.mockResolvedValue([VIDEO]);
});

async function searchFor(text: string) {
  await render(<SearchScreen />);
  const field = screen.getByLabelText('Search YouTube');
  await fireEvent.changeText(field, text);
  await fireEvent(field, 'submitEditing');
}

describe('search', () => {
  it('needs no server: it searches and plays from the phone', async () => {
    mockNative.openStream.mockResolvedValue('http://127.0.0.1:4000/secret/abcdefghijk');
    await searchFor('snow');
    await waitFor(() => expect(screen.getByText('Snowfall')).toBeTruthy());
    expect(mockNative.search).toHaveBeenCalledWith('snow');

    await fireEvent.press(screen.getByText('Snowfall'));
    await waitFor(() =>
      expect(usePlayerStore.getState().currentTrack).toMatchObject({
        id: 'yt-abcdefghijk',
        filePath: 'http://127.0.0.1:4000/secret/abcdefghijk',
      })
    );
  });

  it('says why a search failed', async () => {
    mockNative.search.mockRejectedValue(Object.assign(new Error('x'), { code: 'offline' }));
    await searchFor('snow');
    await waitFor(() => expect(screen.getByText(/You're offline/)).toBeTruthy());
    expect(screen.getByText('Try again')).toBeTruthy();
  });

  it('says under the row why a video does not play', async () => {
    mockNative.openStream.mockRejectedValue(Object.assign(new Error('x'), { code: 'region' }));
    await searchFor('snow');
    await waitFor(() => expect(screen.getByText('Snowfall')).toBeTruthy());
    await fireEvent.press(screen.getByText('Snowfall'));
    await waitFor(() => expect(screen.getByText('Not available in your country')).toBeTruthy());
  });

  it('goes on with a stream that broke off, from where it was', async () => {
    await searchFor('snow');
    await waitFor(() => expect(screen.getByText('Snowfall')).toBeTruthy());
    const player = usePlayerStore.getState();
    const track = { ...VIDEO, id: 'yt-abcdefghijk', artist: '', album: '', filePath: 'http://x' };
    const playing = { isPlaying: true, isBuffering: false, currentTime: 90, duration: 214 };
    await act(async () => {
      player.playFromList([track], 0);
      player._syncPlayback(playing);
      player._setError('Source error');
    });

    const row = await screen.findByText('The stream broke off, tap to go on');
    await fireEvent.press(row);
    expect(mockNative.openStream).not.toHaveBeenCalled();
    expect(usePlayerStore.getState()).toMatchObject({ isPlaying: true, currentTime: 90 });
  });
});

describe('before a search', () => {
  it('lists the songs on their way, and clears failed ones', async () => {
    useYouTubeSaveStore.setState({
      saves: [
        makeSave({ state: 'saving', written: 1, total: 2 }),
        makeSave({ id: 'bbbbbbbbbbb', title: 'Rain', state: 'failed', error: 'private' }),
      ],
    });
    await render(<SearchScreen />);
    expect(screen.getByText('Saving to this phone')).toBeTruthy();
    expect(screen.getByText('Saving 50%')).toBeTruthy();
    expect(screen.getByText('This video is private')).toBeTruthy();

    await fireEvent.press(screen.getByText('Clear failed'));
    expect(screen.queryByText('Rain')).toBeNull();
    expect(mockNative.forget).toHaveBeenCalledWith('bbbbbbbbbbb');
  });
});
