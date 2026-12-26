import { useEffect } from 'react';
import { useSQLiteContext } from 'expo-sqlite';
import { useLastPlayed } from '@/hooks/useLastPlayed';
import { useLibraryLoader } from '@/hooks/useLibraryLoader';
import { useQueueState } from '@/hooks/useQueueState';
import { useRecordPlays } from '@/hooks/useRecordPlays';
import { useYouTubeSaves } from '@/hooks/useYouTubeSaves';
import { usePlaylistStore } from '@/stores/usePlaylistStore';
import { useRadioStore } from '@/stores/useRadioStore';

/**
 * Loads the library, playlists, saved stations and the saved queue once, and starts
 * recording plays, what played last and songs saved from YouTube. Returns whether
 * the library has loaded and the queue is restored.
 */
export function useInitialData(): boolean {
  const db = useSQLiteContext();
  const libraryLoaded = useLibraryLoader();
  useLastPlayed();
  useRecordPlays();
  useYouTubeSaves(libraryLoaded);
  const queueRestored = useQueueState(libraryLoaded);
  useEffect(() => {
    usePlaylistStore.getState().load(db);
    useRadioStore.getState().loadFavorites(db);
  }, [db]);
  return queueRestored;
}
