import { useCallback } from 'react';
import { useSQLiteContext } from 'expo-sqlite';
import { compareVersions, installedVersion } from '@/lib/apk-release';
import { useApkUpdateStore } from '@/stores/useApkUpdateStore';

/** The installed version against the newest APK on GitHub. */
export function useApkUpdate() {
  const db = useSQLiteContext();
  const { loaded, checkedAt, latest, dismissed, checking, failed } = useApkUpdateStore();
  const installed = installedVersion();
  const available =
    latest && installed && compareVersions(latest.version, installed) > 0 ? latest : null;
  /** The newer version, unless its notice (or a later one's) was closed. */
  const notice =
    loaded && available && (!dismissed || compareVersions(available.version, dismissed) > 0)
      ? available
      : null;

  const checkOnStart = useCallback(() => useApkUpdateStore.getState().check(db), [db]);
  const checkNow = useCallback(
    () => useApkUpdateStore.getState().check(db, { manual: true }),
    [db]
  );
  const dismiss = useCallback(() => useApkUpdateStore.getState().dismiss(db), [db]);
  const load = useCallback(
    // Settings shows the saved result; a database error leaves "Not checked yet".
    () =>
      useApkUpdateStore
        .getState()
        .load(db)
        .catch(() => undefined),
    [db]
  );

  return {
    installed,
    latest,
    available,
    notice,
    checkedAt,
    checking,
    failed,
    load,
    checkOnStart,
    checkNow,
    dismiss,
  };
}
