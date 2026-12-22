import type { SQLiteDatabase } from 'expo-sqlite';
import { create } from 'zustand';
import {
  updateYtDlp,
  youtubeFailure,
  ytDlpVersion,
  type YouTubeFailure,
} from '@/modules/youtube-audio';

/** Row in the settings table: when yt-dlp's releases were last looked at, in ms. */
const CHECK_KEY = 'ytDlpCheck';

/**
 * How long a check counts. yt-dlp has a release every few weeks, and a
 * YouTube change that breaks the old one should not last much longer than this.
 */
const CHECK_EVERY_MS = 3 * 24 * 60 * 60 * 1000;

interface YtDlpState {
  version: string | null;
  checkedAt: number | null;
  checking: boolean;
  /** Why the last check asked for in Settings failed. Automatic ones fail silently. */
  failure: YouTubeFailure | null;
  load: (db: SQLiteDatabase) => Promise<void>;
  /** `manual` skips the limit and reports a failure. */
  check: (db: SQLiteDatabase, options?: { manual?: boolean }) => Promise<void>;
}

/** A time in the future (the clock moved) does not count. */
function isFresh(checkedAt: number | null): boolean {
  if (checkedAt === null) return false;
  const age = Date.now() - checkedAt;
  return age >= 0 && age < CHECK_EVERY_MS;
}

export const useYtDlpStore = create<YtDlpState>((set, get) => ({
  version: null,
  checkedAt: null,
  checking: false,
  failure: null,

  load: async db => {
    if (get().version) return;
    const row = await db.getFirstAsync<{ value: string }>(
      'SELECT value FROM settings WHERE key = ?',
      [CHECK_KEY]
    );
    const checkedAt = Number(row?.value);
    set({ checkedAt: checkedAt > 0 ? checkedAt : null, version: await ytDlpVersion() });
  },

  check: async (db, { manual = false } = {}) => {
    try {
      await get().load(db);
      if (get().checking || (!manual && isFresh(get().checkedAt))) return;
      set({ checking: true, failure: null });
      const version = await updateYtDlp();
      const checkedAt = Date.now();
      set({ version, checkedAt, checking: false });
      await db.runAsync('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [
        CHECK_KEY,
        String(checkedAt),
      ]);
    } catch (error) {
      set({ checking: false, failure: manual ? youtubeFailure(error) : null });
    }
  },
}));
