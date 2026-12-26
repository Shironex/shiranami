import { useEffect } from 'react';
import { useSQLiteContext } from 'expo-sqlite';
import { addSavesListener } from '@/modules/youtube-audio';
import { useYouTubeSaveStore } from '@/stores/useYouTubeSaveStore';

/**
 * Follows the native save queue while the app runs. The first read also adds
 * songs that finished while the app was closed, so it waits for the library.
 */
export function useYouTubeSaves(libraryLoaded: boolean): void {
  const db = useSQLiteContext();
  useEffect(() => {
    if (!libraryLoaded) return;
    const refresh = () => {
      useYouTubeSaveStore
        .getState()
        .refresh(db)
        // The queue is kept natively, so nothing is lost: the next change reads it again.
        .catch(() => undefined);
    };
    refresh();
    return addSavesListener(refresh);
  }, [db, libraryLoaded]);
}
