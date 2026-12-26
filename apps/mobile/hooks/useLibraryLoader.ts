import { useEffect, useState } from 'react';
import { InteractionManager } from 'react-native';
import { useSQLiteContext } from 'expo-sqlite';
import { libraryDeps } from '@/lib/library-files';
import { backfillHashes } from '@/lib/library-scan';
import { reloadLibrary } from '@/stores/useRemovalStore';

/**
 * Loads the library from SQLite into the player store once the tabs mount,
 * then, once the screen has settled, hashes and tags rows from older builds.
 * Returns whether that first load has finished.
 */
export function useLibraryLoader(): boolean {
  const db = useSQLiteContext();
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const token = { cancelled: false };
    let task: { cancel: () => void } | null = null;
    reloadLibrary(db)
      .then(() => {
        if (token.cancelled) return;
        task = InteractionManager.runAfterInteractions(() => {
          backfillHashes(db, libraryDeps(), token)
            .then(changed => {
              if (changed > 0 && !token.cancelled) return reloadLibrary(db);
            })
            .catch(() => undefined);
        });
      })
      .finally(() => {
        if (!token.cancelled) setLoaded(true);
      });
    return () => {
      token.cancelled = true;
      task?.cancel();
    };
  }, [db]);
  return loaded;
}
