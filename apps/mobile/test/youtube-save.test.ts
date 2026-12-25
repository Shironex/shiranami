import { migrateDbIfNeeded } from '@/lib/db';
import { loadLibrary } from '@/lib/library';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { useRemovalStore } from '@/stores/useRemovalStore';
import { useYouTubeSaveStore } from '@/stores/useYouTubeSaveStore';
import type { YouTubeSave } from '@/modules/youtube-audio';
import { openTestDb } from './support/sqlite';
import { VIDEO, finishedSave, makeSave } from './support/youtube-audio';

/** The native queue: what the module would keep on disk. */
const mockNative = {
  saves: [] as YouTubeSave[],
  start: jest.fn(async () => undefined),
};

jest.mock('@/modules/youtube-audio', () => ({
  ...jest.requireActual('@/modules/youtube-audio'),
  listSaves: jest.fn(async () => mockNative.saves),
  startSave: () => mockNative.start(),
  cancelSave: jest.fn(async (id: string) => {
    mockNative.saves = mockNative.saves.filter(s => s.id !== id);
  }),
  forgetSave: jest.fn(async (id: string) => {
    mockNative.saves = mockNative.saves.filter(s => s.id !== id);
  }),
}));

const mockDeleteFile = jest.fn();

jest.mock('@/lib/track-files', () => ({
  appFileDeleter: () => ({
    tracksDirUri: 'file:///data/user/0/app/files/tracks/',
    deleteFile: (uri: string) => mockDeleteFile(uri),
  }),
}));

let db: ReturnType<typeof openTestDb>;
const store = () => useYouTubeSaveStore.getState();

beforeEach(async () => {
  db = openTestDb();
  await migrateDbIfNeeded(db);
  mockNative.saves = [];
  mockNative.start.mockReset().mockResolvedValue(undefined);
  mockDeleteFile.mockReset();
  useYouTubeSaveStore.setState({ saves: [] });
  usePlayerStore.setState({ library: [] });
});

afterEach(() => db.close());

describe('finished saves', () => {
  it('become library songs, also when they finished while the app was closed', async () => {
    mockNative.saves = [finishedSave(), makeSave({ id: 'bbbbbbbbbbb' })];
    await store().refresh(db);

    const [track] = usePlayerStore.getState().library;
    expect(track).toMatchObject({
      id: 'yt-abcdefghijk',
      title: 'Snowfall',
      artist: 'Night Band',
      album: 'YouTube',
      duration: 214,
      filePath: 'file:///data/user/0/app/files/tracks/yt-abcdefghijk.m4a',
      albumArt: 'file:///data/user/0/app/files/art/yt-abcdefghijk.jpg',
    });
    // Out of both queues; the one still waiting stays.
    expect(mockNative.saves.map(s => s.id)).toEqual(['bbbbbbbbbbb']);
    expect(store().saves.map(s => s.id)).toEqual(['bbbbbbbbbbb']);
  });

  it('keep the favorite and plays of a song that was there before', async () => {
    mockNative.saves = [finishedSave()];
    await store().refresh(db);
    await db.runAsync('UPDATE tracks SET is_favorite = 1, play_count = 7, missing = 1');
    mockNative.saves = [finishedSave({ cover: null })];
    await store().refresh(db);

    const library = await loadLibrary(db);
    expect(library).toHaveLength(1);
    expect(library[0]).toMatchObject({ isFavorite: true, playCount: 7, albumArt: undefined });
  });

  it('stay in the native queue when the row cannot be written', async () => {
    mockNative.saves = [finishedSave()];
    const broken = {
      ...db,
      runAsync: jest.fn().mockRejectedValue(new Error('database is locked')),
    };
    await store().refresh(broken as unknown as typeof db);
    expect(mockNative.saves).toHaveLength(1);

    await store().refresh(db);
    expect(usePlayerStore.getState().library).toHaveLength(1);
  });

  it('are read once more when something changed during a read', async () => {
    const { listSaves } = jest.requireMock('@/modules/youtube-audio');
    mockNative.saves = [makeSave()];
    const first = store().refresh(db);
    mockNative.saves = [makeSave({ state: 'saving', written: 5, total: 10 })];
    await store().refresh(db);
    await store().refresh(db);
    await first;
    expect(listSaves).toHaveBeenCalledTimes(2);
    expect(store().saves[0].state).toBe('saving');
  });
});

describe('saving', () => {
  it('shows a song as waiting at once and starts it once', async () => {
    const tapped = store().save(VIDEO);
    expect(store().saves).toEqual([makeSave()]);
    await store().save(VIDEO);
    await tapped;
    expect(mockNative.start).toHaveBeenCalledTimes(1);
  });

  it('shows why a song could not be put in line, and lets it be tried again', async () => {
    mockNative.start.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'no_space' }));
    await store().save(VIDEO);
    expect(store().saves).toEqual([makeSave({ state: 'failed', error: 'no_space' })]);

    await store().save(VIDEO);
    expect(store().saves).toEqual([makeSave()]);
  });

  it('finishes a removal that can still be undone before the song is saved again', async () => {
    mockNative.saves = [finishedSave()];
    await store().refresh(db);
    useRemovalStore.getState().remove(db, usePlayerStore.getState().library);
    // By the time the download starts, the old row and file are gone.
    mockNative.start.mockImplementation(async () => {
      expect(await loadLibrary(db)).toEqual([]);
      expect(mockDeleteFile).toHaveBeenCalledTimes(1);
    });
    await store().save(VIDEO);
    expect(mockNative.start).toHaveBeenCalledTimes(1);
    expect(store().saves).toEqual([makeSave()]);

    mockNative.saves = [finishedSave()];
    await store().refresh(db);
    await useRemovalStore.getState().commit();
    expect(await loadLibrary(db)).toHaveLength(1);
    expect(usePlayerStore.getState().library).toHaveLength(1);
    expect(mockDeleteFile).toHaveBeenCalledTimes(1);
  });

  it('does not bring back another song whose removal can still be undone', async () => {
    mockNative.saves = [finishedSave()];
    await store().refresh(db);
    useRemovalStore.getState().remove(db, usePlayerStore.getState().library);
    mockNative.saves = [finishedSave({ id: 'bbbbbbbbbbb', file: '/tracks/yt-bbbbbbbbbbb.m4a' })];
    await store().refresh(db);
    expect(usePlayerStore.getState().library.map(t => t.id)).toEqual(['yt-bbbbbbbbbbb']);
    await useRemovalStore.getState().commit();
  });

  it('drops a cancelled song at once', async () => {
    mockNative.saves = [makeSave()];
    await store().refresh(db);
    await store().cancel(VIDEO.id);
    expect(store().saves).toEqual([]);
    expect(mockNative.saves).toEqual([]);
  });

  /** Holds every wait for a removal until the returned function is called. */
  function holdRemovals() {
    let release = () => {};
    const held = new Promise<void>(resolve => (release = resolve));
    const { settle } = useRemovalStore.getState();
    useRemovalStore.setState({ settle: () => held });
    return async () => {
      release();
      useRemovalStore.setState({ settle });
    };
  }

  it('does not start a song cancelled while it waits for a removal', async () => {
    const release = holdRemovals();
    const tapped = store().save(VIDEO);
    await store().cancel(VIDEO.id);
    await release();
    await tapped;
    expect(mockNative.start).not.toHaveBeenCalled();
    expect(store().saves).toEqual([]);
  });

  it('starts a song once when it is cancelled and saved again during that wait', async () => {
    const release = holdRemovals();
    const first = store().save(VIDEO);
    await store().cancel(VIDEO.id);
    const second = store().save(VIDEO);
    await release();
    await Promise.all([first, second]);
    expect(mockNative.start).toHaveBeenCalledTimes(1);
    expect(store().saves).toEqual([makeSave()]);
  });

  it('still starts a song when the queue is read again during that wait', async () => {
    const release = holdRemovals();
    const tapped = store().save(VIDEO);
    // Another song's progress: the native list does not have this one yet.
    await store().refresh(db);
    await release();
    await tapped;
    expect(mockNative.start).toHaveBeenCalledTimes(1);
  });

  it('clears failed songs and leaves the others', async () => {
    mockNative.saves = [
      makeSave({ state: 'failed', error: 'region' }),
      makeSave({ id: 'bbbbbbbbbbb' }),
    ];
    await store().refresh(db);
    await store().clearFailed();
    expect(mockNative.saves.map(s => s.id)).toEqual(['bbbbbbbbbbb']);
    expect(store().saves.map(s => s.id)).toEqual(['bbbbbbbbbbb']);
  });
});
