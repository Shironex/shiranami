import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import { useLyrics } from '@/hooks/useLyrics';
import { useRefetchLyrics } from '@/hooks/useRefetchLyrics';
import { migrateDbIfNeeded } from '@/lib/db';
import { loadLyrics, lyricsKey, refetchLyrics } from '@/lib/lyrics';
import { Text } from 'react-native';
import { openTestDb } from './support/sqlite';

let mockDb: ReturnType<typeof openTestDb>;
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));

type Answer = { status?: number; body?: unknown } | 'offline';

/** lrclib's answers to the exact lookup and to the search. */
function lrclib(get: Answer, search: Answer = { body: [] }) {
  const fetchMock = jest.fn(async (url: string) => {
    const answer = url.includes('/search?') ? search : get;
    if (answer === 'offline') throw new TypeError('Network request failed');
    const status = answer.status ?? 200;
    return { ok: status < 300, status, json: async () => answer.body };
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

const rows = () =>
  mockDb.getAllAsync<{ key: string; synced: string | null; plain: string | null }>(
    'SELECT * FROM lyrics_cache'
  );

// Titles are unique per test: the in-memory cache lives for the whole run.
const song = (title: string) => ({ title, artist: 'Artist' });
const load = (title: string) => loadLyrics(mockDb, lyricsKey(title, 'Artist')!, song(title));

beforeEach(async () => {
  mockDb = openTestDb();
  await migrateDbIfNeeded(mockDb);
});

afterEach(() => mockDb.close());

describe('stored lyrics', () => {
  it('stores what was fetched under the cache key', async () => {
    lrclib({ body: { syncedLyrics: '[00:01.00] a line', plainLyrics: 'a line' } });

    await load('Stored');

    expect(await rows()).toEqual([
      {
        key: 'stored::artist',
        synced: JSON.stringify([{ time: 1, text: 'a line' }]),
        plain: 'a line',
      },
    ]);
  });

  it('shows stored lyrics offline, without asking', async () => {
    await mockDb.runAsync('INSERT INTO lyrics_cache (key, plain) VALUES (?, ?)', [
      'offline::artist',
      'kept words',
    ]);
    const fetchMock = lrclib('offline');

    const { result } = await renderHook(() => useLyrics('Offline', 'Artist'));
    await act(async () => {});

    expect(result.current.lyrics.plain).toBe('kept words');
    expect(result.current.loading).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['not found', { status: 404 }, { body: [] }],
    ['a record without lyrics', { body: { instrumental: true } }, { body: [] }],
  ] as [string, Answer, Answer][])('stores none found for %s', async (name, get, search) => {
    lrclib(get, search);
    await load(`None ${name}`);
    expect(await rows()).toEqual([{ key: `none ${name}::artist`, synced: null, plain: null }]);
  });

  it.each([
    ['offline', 'offline', { body: [] }],
    ['a search that is offline', { status: 404 }, 'offline'],
    ['a server error', { status: 500 }, { status: 503 }],
    ['a rate limit', { status: 429 }, { status: 429 }],
    ['a failed search', { status: 404 }, { status: 500 }],
    ['a busy lookup and an empty search', { status: 429 }, { body: [] }],
    ['a refused lookup and an empty search', { status: 400 }, { body: [] }],
    ['a search without a list', { status: 404 }, { body: { message: 'x' } }],
  ] as [string, Answer, Answer][])('stores nothing after %s', async (name, get, search) => {
    lrclib(get, search);
    await expect(load(`Failed ${name}`)).rejects.toThrow();
    expect(await rows()).toEqual([]);
  });

  it('shows a search guess made while lrclib was busy, but does not store it', async () => {
    lrclib({ status: 429 }, { body: [{ plainLyrics: 'maybe another version' }] });

    await load('Busy');
    const { result } = await renderHook(() => useLyrics('Busy', 'Artist'));

    expect(result.current.lyrics.plain).toBe('maybe another version');
    expect(await rows()).toEqual([]);
  });

  it('asks without a duration that lrclib would refuse', async () => {
    const fetchMock = lrclib({ status: 404 });
    const ask = (title: string, duration: number) =>
      loadLyrics(mockDb, lyricsKey(title, 'Artist')!, { ...song(title), duration });

    await ask('Hour', 3600);
    await ask('Long mix', 3601);

    const lookups = fetchMock.mock.calls.map(([url]) => url).filter(url => url.includes('/get?'));
    expect(lookups[0]).toContain('duration=3600');
    expect(lookups[1]).not.toContain('duration');
  });

  it('ends loading after a failure', async () => {
    lrclib('offline');
    const { result } = await renderHook(() => useLyrics('Unreachable', 'Artist'));
    await act(async () => {});
    expect(result.current.loading).toBe(false);
    expect(result.current.lyrics).toEqual({ synced: null, plain: null });
  });
});

describe('refetching', () => {
  it('replaces the stored and the shown lyrics', async () => {
    lrclib({ status: 404 });
    const { result } = await renderHook(() => useLyrics('Again', 'Artist'));
    await act(async () => {});

    lrclib({ body: { plainLyrics: 'new words' } });
    await act(async () => void (await refetchLyrics(mockDb, song('Again'))));

    expect(result.current.lyrics.plain).toBe('new words');
    expect((await rows())[0].plain).toBe('new words');
  });

  it('keeps the old lyrics when it fails', async () => {
    lrclib({ body: { plainLyrics: 'old words' } });
    const { result } = await renderHook(() => useLyrics('Keep', 'Artist'));
    await act(async () => {});

    lrclib('offline');
    let outcome;
    await act(async () => {
      outcome = await refetchLyrics(mockDb, song('Keep'));
    });

    expect(outcome).toBe('failed');
    expect(result.current.lyrics.plain).toBe('old words');
    expect((await rows())[0].plain).toBe('old words');
  });

  it('is not overwritten by a slower lookup that started before it', async () => {
    let answerFirst!: () => void;
    globalThis.fetch = jest.fn(
      () =>
        new Promise(resolve => {
          answerFirst = () =>
            resolve({ ok: true, json: async () => ({ plainLyrics: 'stale words' }) });
        })
    ) as unknown as typeof fetch;
    const { result } = await renderHook(() => useLyrics('Race', 'Artist'));
    await act(async () => {});
    const release = answerFirst;

    lrclib({ body: { plainLyrics: 'fresh words' } });
    await act(async () => void (await refetchLyrics(mockDb, song('Race'))));
    await act(async () => release());

    expect(result.current.lyrics.plain).toBe('fresh words');
    expect((await rows())[0].plain).toBe('fresh words');
  });

  it('keeps the newer of two refetches when the older one answers last', async () => {
    let answerOlder!: () => void;
    globalThis.fetch = jest.fn(
      () =>
        new Promise(resolve => {
          answerOlder = () =>
            resolve({ ok: true, json: async () => ({ plainLyrics: 'older words' }) });
        })
    ) as unknown as typeof fetch;
    const older = refetchLyrics(mockDb, song('Twice'));

    lrclib({ body: { plainLyrics: 'newer words' } });
    await refetchLyrics(mockDb, song('Twice'));
    answerOlder();
    await older;

    expect((await rows())[0].plain).toBe('newer words');
  });

  it('reports on the action label and calls back when lyrics arrive', async () => {
    const onFound = jest.fn();
    function Action() {
      const { label, refetch } = useRefetchLyrics(onFound);
      return <Text onPress={() => refetch(song('Label'))}>{label}</Text>;
    }
    await render(<Action />);

    lrclib('offline');
    await fireEvent.press(screen.getByText('Refetch lyrics'));
    await act(async () => {});
    expect(screen.getByText('Could not fetch lyrics. Try again')).toBeTruthy();

    lrclib({ body: { plainLyrics: 'words' } });
    await fireEvent.press(screen.getByText('Could not fetch lyrics. Try again'));
    await act(async () => {});
    expect(onFound).toHaveBeenCalledTimes(1);
  });
});
