import { act, renderHook } from '@testing-library/react-native';
import { useRecordPlays } from '@/hooks/useRecordPlays';
import { usePlayerStore, type Track } from '@/stores/usePlayerStore';

const mockRecordPlay = jest.fn((..._args: unknown[]) => Promise.resolve());

jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => 'db' }));
jest.mock('@/lib/history', () => ({
  ...jest.requireActual('@/lib/history'),
  recordPlay: (...args: unknown[]) => mockRecordPlay(...args),
}));

function track(id: string): Track {
  return { id, title: id, artist: 'A', album: 'B', duration: 200, filePath: `file:///${id}.mp3` };
}

const initial = usePlayerStore.getState();
const player = () => usePlayerStore.getState();
const report = (currentTime: number, isPlaying = true, isBuffering = false) =>
  player()._syncPlayback({ isPlaying, isBuffering, currentTime, duration: 200 });
const [a, b] = [track('a'), track('b')];

beforeEach(async () => {
  mockRecordPlay.mockClear();
  usePlayerStore.setState(initial, true);
  await renderHook(() => useRecordPlays());
});

const restore = () =>
  player().restoreQueue({
    ...{ queue: [a, b], originalQueue: [a, b], queueIndex: 0, queueSource: 'Library' },
    ...{ isShuffled: false, repeatMode: 'off', position: 90 },
  });

describe('useRecordPlays', () => {
  it('records a track that is skipped after playing long enough', async () => {
    await act(async () => {
      player().playFromList([a, b], 0);
      report(90);
      player().next();
    });
    expect(mockRecordPlay.mock.calls).toEqual([['db', 'a', 90, 200]]);
  });

  it('records a track once that broke off after it was heard', async () => {
    await act(async () => {
      player().playFromList([a, b], 0);
      report(90);
      player()._setError('Source error');
      report(90, false);
      player().next();
    });
    expect(mockRecordPlay.mock.calls).toEqual([['db', 'a', 90, 200]]);
  });

  it('does not record a restored track that was never played', async () => {
    await act(async () => {
      restore();
      player().next();
    });
    expect(mockRecordPlay).not.toHaveBeenCalled();
  });

  it('does not record a restored track that broke off before it sounded', async () => {
    await act(async () => {
      restore();
      player().play();
      report(0, true, true);
      player()._setError('Source error');
      player().next();
    });
    expect(mockRecordPlay).not.toHaveBeenCalled();
  });
});
