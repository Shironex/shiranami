import type { SQLiteDatabase } from 'expo-sqlite';
import { create } from 'zustand';
import { withLibraryLock } from '@/lib/library-scan';
import { addSavedTrack, youtubeTrackId } from '@/lib/youtube-save';
import {
  cancelSave,
  forgetSave,
  listSaves,
  startSave,
  youtubeFailure,
  type YouTubeSave,
  type YouTubeVideo,
} from '@/modules/youtube-audio';
import { reloadLibrary, useRemovalStore } from '@/stores/useRemovalStore';

interface YouTubeSaveState {
  /** The native save queue as last read, oldest first. Finished songs are not in it. */
  saves: YouTubeSave[];
  /** Reads the queue again and moves finished songs to the library. */
  refresh: (db: SQLiteDatabase) => Promise<void>;
  /** Puts a song in line. One already there is not added twice. */
  save: (video: YouTubeVideo) => Promise<void>;
  /** Takes a song out of the line and drops its partial file. */
  cancel: (videoId: string) => Promise<void>;
  /** Forgets every failed save. */
  clearFailed: () => Promise<void>;
}

function entry({ id, title, uploader, duration }: YouTubeVideo): YouTubeSave {
  return {
    ...{ id, title, uploader, duration },
    ...{ state: 'queued', error: null, written: 0, total: 0, file: null, cover: null },
  };
}

/** Adds finished songs to the library. A song whose row cannot be written stays in the queue. */
async function collect(db: SQLiteDatabase, finished: YouTubeSave[]): Promise<void> {
  let added = 0;
  for (const save of finished) {
    try {
      await withLibraryLock(() => addSavedTrack(db, save));
      await forgetSave(save.id);
      added++;
    } catch {
      // Tried again with the next change, or when the app starts.
    }
  }
  if (added > 0) await reloadLibrary(db);
}

/** Changes arrive faster than they are read; one more read after the running one catches up. */
let reading = false;
let readAgain = false;

/**
 * The newest wish to save each song. A save waits before it starts, and a cancel
 * or a later save takes its wish away. The list cannot tell this: reading the
 * native queue drops a song that has not reached it yet.
 */
const wanted = new Map<string, symbol>();

export const useYouTubeSaveStore = create<YouTubeSaveState>((set, get) => ({
  saves: [],

  refresh: async db => {
    if (reading) {
      readAgain = true;
      return;
    }
    reading = true;
    try {
      do {
        readAgain = false;
        const all = await listSaves();
        const finished = all.filter(s => s.state === 'saved');
        // First into the library, then out of the queue: the row goes from
        // "saving" to "on this phone" without a moment of neither.
        await collect(db, finished);
        set({ saves: all.filter(s => s.state !== 'saved') });
      } while (readAgain);
    } finally {
      reading = false;
    }
  },

  save: async video => {
    const others = get().saves.filter(s => s.id !== video.id);
    const known = get().saves.find(s => s.id === video.id);
    if (known && known.state !== 'failed') return;
    // Shown at once; the native queue's own answer follows.
    set({ saves: [...others, entry(video)] });
    const wish = Symbol();
    wanted.set(video.id, wish);
    try {
      // A removal that can still be undone would later delete the new row and file.
      await useRemovalStore.getState().settle(youtubeTrackId(video.id));
      if (wanted.get(video.id) !== wish) return;
      await startSave(video);
    } catch (error) {
      const failed: YouTubeSave = {
        ...entry(video),
        state: 'failed',
        error: youtubeFailure(error),
      };
      set(s => ({ saves: s.saves.map(e => (e.id === video.id ? failed : e)) }));
    }
  },

  cancel: async videoId => {
    wanted.delete(videoId);
    set(s => ({ saves: s.saves.filter(e => e.id !== videoId) }));
    await cancelSave(videoId);
  },

  clearFailed: async () => {
    const failed = get().saves.filter(s => s.state === 'failed');
    set(s => ({ saves: s.saves.filter(e => e.state !== 'failed') }));
    for (const save of failed) await forgetSave(save.id);
  },
}));
