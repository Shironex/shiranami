import { useCallback, useEffect } from 'react';
import { useSQLiteContext } from 'expo-sqlite';
import { useYtDlpStore } from '@/stores/useYtDlpStore';

/** Looks for a newer yt-dlp when the last look was some days ago. For the screen that needs it. */
export function useYtDlpCheck(): void {
  const db = useSQLiteContext();
  useEffect(() => {
    useYtDlpStore.getState().check(db);
  }, [db]);
}

/** The yt-dlp in use and a check on demand, for Settings. */
export function useYtDlp() {
  const db = useSQLiteContext();
  const { version, checkedAt, checking, failure } = useYtDlpStore();

  useEffect(() => {
    useYtDlpStore
      .getState()
      .load(db)
      // The row then shows no version.
      .catch(() => undefined);
  }, [db]);
  const checkNow = useCallback(() => useYtDlpStore.getState().check(db, { manual: true }), [db]);

  return { version, checkedAt, checking, failure, checkNow };
}
