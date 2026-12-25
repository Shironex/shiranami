import { act, renderHook } from '@testing-library/react-native';
import { useQueueState } from '@/hooks/useQueueState';
import { migrateDbIfNeeded } from '@/lib/db';
import { useLastPlayedStore } from '@/lib/last-played';
import { loadQueue, resolveQueue, saveQueue, type SavedQueue } from '@/lib/queue-state';
import { attachTransport, usePlayerStore, type Track } from '@/stores/usePlayerStore';
import { openTestDb } from './support/sqlite';

let mockDb: ReturnType<typeof openTestDb>;
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));

function track(id: string, extra: Partial<Track> = {}): Track {
  return {
    id,
    title: id,
    artist: 'A',
    album: 'B',
    duration: 200,
    filePath: `file:///${id}`,
    ...extra,
  };
}

const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(id => track(id));
const initial = usePlayerStore.getState();
const store = () => usePlayerStore.getState();
const ids = (tracks: Track[]) => tracks.map(t => t.id);
const transport = {
  load: jest.fn(),
  play: jest.fn(),
  pause: jest.fn(),
  seekTo: jest.fn(),
  stop: jest.fn(),
  setVolume: jest.fn(),
};
let detach: () => void;

beforeEach(async () => {
  usePlayerStore.setState(initial, true);
  usePlayerStore.setState({ library: [a, b, c, d] });
  useLastPlayedStore.setState({ track: null, station: null, loaded: true });
  mockDb = openTestDb();
  await migrateDbIfNeeded(mockDb);
  detach = attachTransport(transport);
});

afterEach(() => {
  detach();
  mockDb.close();
});

async function launch() {
  const hook = await renderHook(() => useQueueState(true));
  await act(async () => {});
  return hook;
}

/** A new process: the store is empty again, the database is not. */
async function restart(library: Track[] = [a, b, c, d]) {
  usePlayerStore.setState(initial, true);
  usePlayerStore.setState({ library });
  jest.clearAllMocks();
  return launch();
}

const saved = (extra: Partial<SavedQueue> = {}): SavedQueue => ({
  queue: ['a', 'b', 'c', 'd'],
  originalQueue: ['a', 'b', 'c', 'd'],
  queueSource: 'Library',
  queueIndex: 1,
  isShuffled: false,
  repeatMode: 'off',
  ...extra,
});

describe('saving the queue', () => {
  it('stores ids, order, index, shuffle, repeat and source', async () => {
    await launch();
    await act(async () => {
      store().playFromList([a, b, c, d], 1, 'Favorites');
      store().toggleShuffle();
      store().cycleRepeatMode();
    });

    expect(await loadQueue(mockDb)).toEqual({
      queue: ids(store().queue),
      originalQueue: ['a', 'b', 'c', 'd'],
      queueSource: 'Favorites',
      queueIndex: 0,
      isShuffled: true,
      repeatMode: 'all',
    });
  });

  it('does not write on position ticks', async () => {
    await launch();
    await act(async () => store().playFromList([a, b], 0));
    const write = jest.spyOn(mockDb, 'runAsync');

    await act(async () =>
      store()._syncPlayback({ isPlaying: true, isBuffering: false, currentTime: 9, duration: 200 })
    );

    expect(write).not.toHaveBeenCalled();
  });

  it('keeps the library queue while radio plays and after the station is closed', async () => {
    await launch();
    await act(async () => store().playFromList([a, b], 1));
    await act(async () => store().playFromList([track('radio', { isLive: true })], 0, 'Radio'));
    await act(async () => store().clearQueue());

    expect(await loadQueue(mockDb)).toMatchObject({ queue: ['a', 'b'], queueIndex: 1 });
  });

  it('saves a cleared queue', async () => {
    await launch();
    await act(async () => store().playFromList([a, b], 0));
    await act(async () => store().clearQueue());

    expect(await loadQueue(mockDb)).toMatchObject({ queue: [], queueIndex: -1 });
  });

  it('writes nothing before the library has loaded', async () => {
    await saveQueue(mockDb, saved(), saved());
    const write = jest.spyOn(mockDb, 'runAsync');
    const { result } = await renderHook(() => useQueueState(false));
    await act(async () => store().cycleRepeatMode());

    expect(result.current).toBe(false);
    expect(store().queue).toEqual([]);
    expect(write).not.toHaveBeenCalled();
  });

  it('writes the lists again with a change made while writing them failed', async () => {
    await launch();
    await act(async () => store().playFromList([a, b], 0));
    jest.spyOn(mockDb, 'runAsync').mockRejectedValueOnce(new Error('disk full'));

    await act(async () => {
      store().playFromList([b, a], 1);
      store().cycleRepeatMode();
    });

    expect(await loadQueue(mockDb)).toMatchObject({
      queue: ['b', 'a'],
      queueIndex: 1,
      repeatMode: 'all',
    });
  });
});

describe('restoring the queue', () => {
  it('comes back paused at the saved position, then loads and seeks on the first play', async () => {
    const first = await launch();
    await act(async () => store().playFromList([a, b, c], 1));
    await first.unmount();
    useLastPlayedStore.setState({ track: { id: 'b', position: 42 }, station: null });

    const hook = await restart();

    expect(hook.result.current).toBe(true);
    expect(ids(store().queue)).toEqual(['a', 'b', 'c']);
    expect(store()).toMatchObject({ queueIndex: 1, currentTime: 42, isPlaying: false });
    expect(transport.load).not.toHaveBeenCalled();
    expect(transport.play).not.toHaveBeenCalled();

    // The empty engine reports zero: the saved position stays.
    const report = { isBuffering: false, currentTime: 0, duration: 0 };
    await act(async () => store()._syncPlayback({ ...report, isPlaying: false }));
    expect(store().currentTime).toBe(42);

    await act(async () => store().togglePlay());
    expect(transport.load).toHaveBeenCalledWith(b);
    expect(transport.play).toHaveBeenCalled();
    await act(async () => store()._syncPlayback({ ...report, isPlaying: false }));
    expect(store().currentTime).toBe(42);
    expect(transport.seekTo).not.toHaveBeenCalled();
    await act(async () => store()._syncPlayback({ ...report, isPlaying: true, duration: 200 }));
    expect(transport.seekTo).toHaveBeenCalledWith(42);
    expect(store().currentTime).toBe(42);
  });

  it('resumes from where the user seeked before the first play', async () => {
    await saveQueue(mockDb, saved(), saved());
    await launch();

    await act(async () => store().seek(90));
    await act(async () => store().play());
    await act(async () =>
      store()._syncPlayback({ isPlaying: true, isBuffering: false, currentTime: 0, duration: 200 })
    );

    expect(transport.seekTo).toHaveBeenLastCalledWith(90);
  });

  it('keeps the saved position shown and stored while the resume seek is on its way', async () => {
    const report = { isPlaying: true, isBuffering: false, duration: 200 };
    await saveQueue(mockDb, saved(), saved());
    await launch();
    await act(async () => store().seek(90));
    await act(async () => store().play());
    transport.seekTo.mockClear();

    await act(async () => store()._syncPlayback({ ...report, currentTime: 0 }));
    await act(async () => store()._syncPlayback({ ...report, currentTime: 0 }));
    expect(store().currentTime).toBe(90);
    expect(transport.seekTo).toHaveBeenCalledTimes(1);

    await act(async () => store()._syncPlayback({ ...report, currentTime: 90.5 }));
    expect(store().currentTime).toBe(90.5);
  });

  it('follows the engine when a resumed track never reports a duration', async () => {
    await saveQueue(mockDb, saved(), saved());
    await launch();
    await act(async () => store().seek(90));
    await act(async () => store().play());

    await act(async () =>
      store()._syncPlayback({ isPlaying: true, isBuffering: false, currentTime: 5, duration: 0 })
    );
    expect(store().currentTime).toBe(5);
  });

  it('skips tracks removed from the library and moves to the next one', async () => {
    await saveQueue(mockDb, saved(), saved());
    useLastPlayedStore.setState({ track: { id: 'b', position: 42 }, station: null });

    await restart([a, d]);

    expect(ids(store().queue)).toEqual(['a', 'd']);
    expect(store().currentTrack?.id).toBe('d');
    expect(store()).toMatchObject({ queueIndex: 1, currentTime: 0, isPlaying: false });
    expect((await loadQueue(mockDb))?.queue).toEqual(['a', 'd']);
  });

  it('keeps the saved queue when the library came up empty', async () => {
    await saveQueue(mockDb, saved(), saved());

    await restart([]);

    expect(store().currentTrack).toBeNull();
    expect((await loadQueue(mockDb))?.queue).toEqual(['a', 'b', 'c', 'd']);
  });

  it('leaves a queue the user already started alone', async () => {
    await saveQueue(mockDb, saved(), saved());
    store().playFromList([c], 0);

    await launch();

    expect(ids(store().queue)).toEqual(['c']);
    expect((await loadQueue(mockDb))?.queue).toEqual(['c']);
  });

  it('does not start audio when the restored current track is removed', async () => {
    await saveQueue(mockDb, saved(), saved());
    await launch();

    await act(async () => void store().removeTracks(['b']));

    expect(store().currentTrack?.id).toBe('c');
    expect(store().isPlaying).toBe(false);
    expect(transport.load).not.toHaveBeenCalled();
  });
});

describe('resolveQueue', () => {
  it('falls back to the end, or the start on repeat all, when the tail is gone', () => {
    const tail = saved({ queueIndex: 3 });
    expect(resolveQueue(tail, [a, b], null).queueIndex).toBe(1);
    expect(resolveQueue({ ...tail, repeatMode: 'all' }, [a, b], null).queueIndex).toBe(0);
  });
});
