import type { SQLiteDatabase } from 'expo-sqlite';

export interface LyricLine {
  time: number;
  text: string;
}

export interface LyricsResult {
  synced: LyricLine[] | null;
  plain: string | null;
}

/** What a lookup needs to know about a song. */
export interface LyricsSong {
  title: string;
  artist: string;
  album?: string;
  duration?: number;
}

const LRCLIB_BASE = 'https://lrclib.net/api';
/** Seconds. lrclib refuses an exact lookup with a longer duration. */
const LRCLIB_MAX_DURATION = 3600;

export const NO_LYRICS: LyricsResult = { synced: null, plain: null };

export function lyricsKey(title?: string, artist?: string): string | null {
  return title && artist ? `${title.toLowerCase()}::${artist.toLowerCase()}` : null;
}

function parseLrc(lrc: string): LyricLine[] {
  const lines: LyricLine[] = [];
  const regex = /\[(\d{2}):(\d{2})\.(\d{2,3})\]\s*(.*)/;

  for (const rawLine of lrc.split('\n')) {
    const match = rawLine.match(regex);
    if (match) {
      const minutes = parseInt(match[1], 10);
      const seconds = parseInt(match[2], 10);
      const ms = match[3].length === 2 ? parseInt(match[3], 10) * 10 : parseInt(match[3], 10);
      const time = minutes * 60 + seconds + ms / 1000;
      const text = match[4].trim();
      if (text) lines.push({ time, text });
    }
  }

  return lines.sort((a, b) => a.time - b.time);
}

interface LrclibRecord {
  syncedLyrics?: string;
  plainLyrics?: string;
}

function toResult(record: LrclibRecord | undefined): LyricsResult {
  return {
    synced: record?.syncedLyrics ? parseLrc(record.syncedLyrics) : null,
    plain: record?.plainLyrics ?? null,
  };
}

interface Answer {
  lyrics: LyricsResult;
  /** False when the exact lookup was refused, so this is only a search guess. */
  exactAsked: boolean;
}

/**
 * Asks lrclib. An empty result means lrclib answered that it has nothing;
 * anything that is not such an answer (offline, rate limit, server error)
 * throws, so it is never remembered as "no lyrics".
 */
async function fetchFromLrclib({ title, artist, album, duration }: LyricsSong): Promise<Answer> {
  const params = new URLSearchParams({
    track_name: title,
    artist_name: artist,
  });
  if (album && album !== 'Unknown Album') params.set('album_name', album);
  const seconds = Math.round(duration ?? 0);
  if (seconds > 0 && seconds <= LRCLIB_MAX_DURATION) params.set('duration', String(seconds));

  const res = await fetch(`${LRCLIB_BASE}/get?${params}`);
  if (res.ok) return { lyrics: toResult((await res.json()) as LrclibRecord), exactAsked: true };
  const exactAsked = res.status === 404;

  // Try search fallback
  const searchRes = await fetch(
    `${LRCLIB_BASE}/search?q=${encodeURIComponent(`${title} ${artist}`)}`
  );
  if (!searchRes.ok) throw new Error(`lrclib search failed: ${searchRes.status}`);
  const results = (await searchRes.json()) as LrclibRecord[];
  if (!Array.isArray(results)) throw new Error('lrclib search sent no list');
  // The exact lookup may have the song when it was too busy or refused to say.
  if (results.length === 0 && !exactAsked) {
    throw new Error(`lrclib lookup failed: ${res.status}`);
  }
  return { lyrics: toResult(results[0]), exactAsked };
}

async function loadStored(db: SQLiteDatabase, key: string): Promise<LyricsResult | null> {
  const row = await db.getFirstAsync<{ synced: string | null; plain: string | null }>(
    'SELECT synced, plain FROM lyrics_cache WHERE key = ?',
    [key]
  );
  if (!row) return null;
  return { synced: row.synced ? (JSON.parse(row.synced) as LyricLine[]) : null, plain: row.plain };
}

async function store(db: SQLiteDatabase, key: string, lyrics: LyricsResult): Promise<void> {
  await db.runAsync('INSERT OR REPLACE INTO lyrics_cache (key, synced, plain) VALUES (?, ?, ?)', [
    key,
    lyrics.synced ? JSON.stringify(lyrics.synced) : null,
    lyrics.plain,
  ]);
}

const cache = new Map<string, LyricsResult>();
const listeners = new Set<() => void>();
/** Numbers the refetches in the order they were asked for. */
let lastRefetch = 0;
/** The newest refetch that answered, by song, so an older lookup cannot overwrite it. */
const refetches = new Map<string, number>();

function remember(key: string, lyrics: LyricsResult): void {
  cache.set(key, lyrics);
  listeners.forEach(listener => listener());
}

export function cachedLyrics(key: string): LyricsResult | undefined {
  return cache.get(key);
}

export function subscribeLyrics(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The stored lyrics of a song, or a fresh lookup that is then stored. Throws
 * when the song is not stored and lrclib could not be asked.
 */
export async function loadLyrics(db: SQLiteDatabase, key: string, song: LyricsSong): Promise<void> {
  const epoch = refetches.get(key);
  // A database that cannot be read still leaves the network.
  const stored = await loadStored(db, key).catch(() => null);
  const { lyrics, exactAsked } = stored
    ? { lyrics: stored, exactAsked: false }
    : await fetchFromLrclib(song);
  if (refetches.get(key) !== epoch) return;
  remember(key, lyrics);
  // A guess lasts for this run only; the next one asks for the exact song again.
  if (exactAsked) await store(db, key, lyrics).catch(() => undefined);
}

export type RefetchOutcome = 'found' | 'none' | 'failed';

/** Asks lrclib again for one song. A failed lookup keeps what was there. */
export async function refetchLyrics(db: SQLiteDatabase, song: LyricsSong): Promise<RefetchOutcome> {
  const key = lyricsKey(song.title, song.artist);
  if (!key) return 'none';
  const turn = ++lastRefetch;
  let lyrics: LyricsResult;
  try {
    const answer = await fetchFromLrclib(song);
    if (!answer.exactAsked) return 'failed';
    lyrics = answer.lyrics;
  } catch {
    return 'failed';
  }
  if (turn > (refetches.get(key) ?? 0)) {
    refetches.set(key, turn);
    remember(key, lyrics);
    await store(db, key, lyrics).catch(() => undefined);
  }
  return lyrics.synced || lyrics.plain ? 'found' : 'none';
}
