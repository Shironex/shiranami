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
/** The same for the last automatic check that failed. */
const FAILED_KEY = 'ytDlpFailedCheck';

/**
 * How long a check counts. yt-dlp has a release every few weeks, and a
 * YouTube change that breaks the old one should not last much longer than this.
 */
const CHECK_EVERY_MS = 3 * 24 * 60 * 60 * 1000;

interface YtDlpState {
  version: string | null;
  checkedAt: number | null;
  /** Holds off the next automatic check like `checkedAt`, without counting as one. */
  failedAt: number | null;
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

async function readTime(db: SQLiteDatabase, key: string): Promise<number | null> {
  const row = await db.getFirstAsync<{ value: string }>(
    'SELECT value FROM settings WHERE key = ?',
    [key]
  );
  const time = Number(row?.value);
  return time > 0 ? time : null;
}

async function writeTime(db: SQLiteDatabase, key: string, time: number): Promise<void> {
  await db.runAsync('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [
    key,
    String(time),
  ]);
}

export const useYtDlpStore = create<YtDlpState>((set, get) => ({
  version: null,
  checkedAt: null,
  failedAt: null,
  checking: false,
  failure: null,

  load: async db => {
    if (!get().version) {
      const checkedAt = await readTime(db, CHECK_KEY);
      const failedAt = await readTime(db, FAILED_KEY);
      set({ checkedAt, failedAt });
    }
    // Asked every time: only a started Python knows which release really loaded.
    set({ version: await ytDlpVersion() });
  },

  check: async (db, { manual = false } = {}) => {
    try {
      await get().load(db);
      const { checking, checkedAt: last, failedAt } = get();
      if (checking || (!manual && (isFresh(last) || isFresh(failedAt)))) return;
      set({ checking: true, failure: null });
      const version = await updateYtDlp();
      const checkedAt = Date.now();
      set({ version, checkedAt, checking: false });
      await writeTime(db, CHECK_KEY, checkedAt);
    } catch (error) {
      const failure = youtubeFailure(error);
      set({ checking: false, failure: manual ? failure : null });
      // Without a connection nothing was downloaded, so the next look may try again.
      // Anything else would fetch the same release again each time.
      if (manual || failure === 'offline' || failure === 'network') return;
      const failedAt = Date.now();
      set({ failedAt });
      await writeTime(db, FAILED_KEY, failedAt).catch(() => undefined);
    }
  },
}));
