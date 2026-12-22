import type { SQLiteDatabase } from 'expo-sqlite';
import type { PlayerStore, RepeatMode, RestoredQueue, Track } from '@/stores/usePlayerStore';

/** The queue as track ids, so thousands of songs stay a small row. */
export interface SavedLists {
  queue: string[];
  originalQueue: string[];
  queueSource: string;
}

/** What changes while the lists stay the same, stored apart so it is cheap to write. */
export interface SavedCursor {
  queueIndex: number;
  isShuffled: boolean;
  repeatMode: RepeatMode;
}

export type SavedQueue = SavedLists & SavedCursor;

const LISTS = 'lists';
const CURSOR = 'cursor';

export function queueLists(state: PlayerStore): SavedLists {
  return {
    queue: state.queue.map(t => t.id),
    originalQueue: state.originalQueue.map(t => t.id),
    queueSource: state.queueSource,
  };
}

export function queueCursor(state: PlayerStore): SavedCursor {
  return {
    queueIndex: state.queueIndex,
    isShuffled: state.isShuffled,
    repeatMode: state.repeatMode,
  };
}

/** One statement, so the lists and the index into them never get out of step. */
export async function saveQueue(
  db: SQLiteDatabase,
  cursor: SavedCursor,
  lists?: SavedLists
): Promise<void> {
  const rows = [[CURSOR, JSON.stringify(cursor)]];
  if (lists) rows.push([LISTS, JSON.stringify(lists)]);
  await db.runAsync(
    `INSERT OR REPLACE INTO queue_state (key, value) VALUES ${rows.map(() => '(?, ?)').join(', ')}`,
    rows.flat()
  );
}

function parse(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    // A damaged value counts as nothing saved.
    return {};
  }
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

export async function loadQueue(db: SQLiteDatabase): Promise<SavedQueue | null> {
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    'SELECT key, value FROM queue_state'
  );
  if (rows.length === 0) return null;
  const raw = Object.fromEntries(rows.map(r => [r.key, r.value]));
  const lists = parse(raw[LISTS]);
  const cursor = parse(raw[CURSOR]);
  const { queueSource } = lists;
  const { queueIndex, repeatMode } = cursor;
  return {
    queue: strings(lists.queue),
    originalQueue: strings(lists.originalQueue),
    queueSource: typeof queueSource === 'string' ? queueSource : 'Library',
    queueIndex: typeof queueIndex === 'number' ? queueIndex : -1,
    isShuffled: cursor.isShuffled === true,
    repeatMode: repeatMode === 'all' || repeatMode === 'one' ? repeatMode : 'off',
  };
}

/**
 * Turns saved ids back into library tracks. Songs that left the library (or
 * never were in it, like a YouTube stream) are skipped. The index follows its
 * song; when that song is gone it points at the next one left. `last` is the
 * saved position, used only when it belongs to the song at the index.
 */
export function resolveQueue(
  saved: SavedQueue,
  library: Track[],
  last: { id: string; position: number } | null
): RestoredQueue {
  const byId = new Map(library.map(t => [t.id, t]));
  const tracks = (ids: string[]) => ids.flatMap(id => byId.get(id) ?? []);
  const queue = tracks(saved.queue);
  const before = tracks(saved.queue.slice(0, Math.max(0, saved.queueIndex))).length;
  // Past the end means the current song and all after it are gone.
  const past = saved.repeatMode === 'all' ? 0 : queue.length - 1;
  const queueIndex = before < queue.length ? before : past;
  const current = queue[queueIndex];
  return {
    queue,
    originalQueue: tracks(saved.originalQueue),
    queueIndex,
    queueSource: saved.queueSource,
    isShuffled: saved.isShuffled,
    repeatMode: saved.repeatMode,
    position: current && last?.id === current.id ? last.position : 0,
  };
}
