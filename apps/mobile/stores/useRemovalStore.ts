import type { SQLiteDatabase } from 'expo-sqlite';
import { create } from 'zustand';
import { loadLibrary } from '@/lib/library';
import { deleteOwnedFiles, deleteTracksFromDb } from '@/lib/removal';
import { appFileDeleter } from '@/lib/track-files';
import { usePlayerStore, type RemovedQueueEntry, type Track } from '@/stores/usePlayerStore';
import { usePlaylistStore } from '@/stores/usePlaylistStore';

/** How long "Removed · Undo" stays before the removal becomes final. */
export const UNDO_WINDOW_MS = 5000;

interface PendingRemoval {
  tracks: Track[];
  queueEntries: RemovedQueueEntry[];
  db: SQLiteDatabase;
}

interface RemovalState {
  pending: PendingRemoval | null;
}

interface RemovalActions {
  /**
   * Takes songs out of the library, playlists and queue right away, but leaves
   * SQLite and the files alone until the undo window ends. The window is the
   * soft delete: nothing is written, so an undo cannot lose anything.
   */
  remove: (db: SQLiteDatabase, tracks: Track[]) => void;
  undo: () => Promise<void>;
  /** Makes the pending removal final: rows first, then the app's own files. */
  commit: () => Promise<void>;
  /** Waits until no removal can touch this song's row or file any more, ending its undo window. */
  settle: (trackId: string) => Promise<void>;
}

let timer: ReturnType<typeof setTimeout> | null = null;

function clearTimer() {
  if (timer) clearTimeout(timer);
  timer = null;
}

/** Songs whose removal is being written right now; SQLite may still have them. */
const leaving = new Set<string>();
/** Resolves once every removal that was started has been written. */
let written: Promise<void> = Promise.resolve();

/** Keeps every song on its way out off the screen, until its rows are gone or it is back. */
function hideRemoved(pending: PendingRemoval | null) {
  const waiting = pending?.tracks.map(t => t.id) ?? [];
  usePlaylistStore.getState().setHidden([...leaving, ...waiting]);
}

/**
 * Shows the library as SQLite has it, without the songs that are on their way
 * out: until the undo window ends SQLite still has those. Every reload of the
 * library goes through here.
 */
export async function reloadLibrary(db: SQLiteDatabase): Promise<void> {
  const hidden = () => usePlaylistStore.getState().hiddenTrackIds;
  let left: string[];
  let tracks: Track[];
  do {
    left = hidden();
    tracks = await loadLibrary(db);
    // A removal began, ended or was undone during the read, so it may be out of date.
  } while (left !== hidden());
  const ids = new Set(left);
  usePlayerStore.getState().setLibrary(tracks.filter(t => !ids.has(t.id)));
}

async function reloadAll(db: SQLiteDatabase) {
  await reloadLibrary(db);
  await usePlaylistStore.getState().load(db);
}

async function write({ db, tracks }: PendingRemoval) {
  const ids = tracks.map(t => t.id);
  const stillPending = () => useRemovalStore.getState().pending;
  ids.forEach(id => leaving.add(id));
  try {
    await deleteTracksFromDb(db, ids);
  } catch {
    // Nothing was deleted, so show the songs again instead of hiding them for good.
    ids.forEach(id => leaving.delete(id));
    hideRemoved(stillPending());
    await reloadAll(db);
    return;
  }
  ids.forEach(id => leaving.delete(id));
  hideRemoved(stillPending());
  deleteOwnedFiles(
    tracks.map(t => t.filePath),
    appFileDeleter()
  );
}

export const useRemovalStore = create<RemovalState & RemovalActions>((set, get) => ({
  pending: null,

  remove: (db, tracks) => {
    if (tracks.length === 0) return;
    // One undo at a time: a second removal finalises the first.
    void get().commit();

    const ids = tracks.map(t => t.id);
    const queueEntries = usePlayerStore.getState().removeTracks(ids);
    set({ pending: { tracks, queueEntries, db } });
    hideRemoved(get().pending);

    timer = setTimeout(() => void get().commit(), UNDO_WINDOW_MS);
  },

  undo: async () => {
    const pending = get().pending;
    if (!pending) return;
    clearTimer();
    set({ pending: null });
    hideRemoved(null);
    await reloadAll(pending.db);
    usePlayerStore.getState().restoreQueueEntries(pending.queueEntries);
  },

  commit: async () => {
    const pending = get().pending;
    if (!pending) return written;
    clearTimer();
    set({ pending: null });
    const writing = write(pending);
    written = Promise.allSettled([written, writing]).then(() => undefined);
    return writing;
  },

  settle: async trackId => {
    if (get().pending?.tracks.some(t => t.id === trackId)) await get().commit();
    await written;
  },
}));
