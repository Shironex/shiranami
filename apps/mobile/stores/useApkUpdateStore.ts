import type { SQLiteDatabase } from 'expo-sqlite';
import { create } from 'zustand';
import { fetchLatestApk, toApkRelease, type ApkRelease } from '@/lib/apk-release';

/** Rows in the settings table. */
const CHECK_KEY = 'apkCheck';
const DISMISSED_KEY = 'apkDismissed';

/** How long a successful check counts before a start asks again. */
const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;

interface ApkUpdateState {
  loaded: boolean;
  /** When GitHub last answered, in ms. */
  checkedAt: number | null;
  latest: ApkRelease | null;
  /** The version whose notice was closed. */
  dismissed: string | null;
  checking: boolean;
  /** A check asked for in Settings failed. Automatic ones fail silently. */
  failed: boolean;
  load: (db: SQLiteDatabase) => Promise<void>;
  /** `manual` skips the once a day limit and reports a failure. */
  check: (db: SQLiteDatabase, options?: { manual?: boolean }) => Promise<void>;
  dismiss: (db: SQLiteDatabase) => Promise<void>;
}

function put(db: SQLiteDatabase, key: string, value: string) {
  return db.runAsync('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, value]);
}

function parseCheck(raw: string | undefined) {
  try {
    const value = JSON.parse(raw ?? '') as { checkedAt?: unknown; latest?: unknown };
    if (typeof value.checkedAt === 'number') {
      return { checkedAt: value.checkedAt, latest: toApkRelease(value.latest) };
    }
  } catch {
    // Nothing saved, or damaged: the same as never checked.
  }
  return { checkedAt: null, latest: null };
}

/** A check in the last day. A time in the future (the clock moved) does not count. */
function isFresh(checkedAt: number | null): boolean {
  if (checkedAt === null) return false;
  const age = Date.now() - checkedAt;
  return age >= 0 && age < CHECK_EVERY_MS;
}

export const useApkUpdateStore = create<ApkUpdateState>((set, get) => ({
  loaded: false,
  checkedAt: null,
  latest: null,
  dismissed: null,
  checking: false,
  failed: false,

  load: async db => {
    if (get().loaded) return;
    const rows = await db.getAllAsync<{ key: string; value: string }>(
      'SELECT key, value FROM settings WHERE key IN (?, ?)',
      [CHECK_KEY, DISMISSED_KEY]
    );
    if (get().loaded) return;
    const raw = Object.fromEntries(rows.map(r => [r.key, r.value]));
    set({ ...parseCheck(raw[CHECK_KEY]), dismissed: raw[DISMISSED_KEY] ?? null, loaded: true });
  },

  check: async (db, { manual = false } = {}) => {
    try {
      await get().load(db);
      if (get().checking || (!manual && isFresh(get().checkedAt))) return;
      set({ checking: true, failed: false });
      const latest = await fetchLatestApk();
      const checkedAt = Date.now();
      set({ latest, checkedAt, checking: false });
      // If the write fails the check still counts until the next start.
      await put(db, CHECK_KEY, JSON.stringify({ checkedAt, latest })).catch(() => undefined);
    } catch {
      // Nothing is saved, so an offline start does not use up the day's check.
      set({ checking: false, failed: manual });
    }
  },

  dismiss: async db => {
    const version = get().latest?.version;
    if (!version) return;
    set({ dismissed: version });
    // If the write fails the notice stays closed until the next start.
    await put(db, DISMISSED_KEY, version).catch(() => undefined);
  },
}));
