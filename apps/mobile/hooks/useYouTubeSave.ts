import { useCallback, useMemo } from 'react';
import { requestNotificationsOnce } from '@/lib/playback-service';
import type { SearchResult } from '@/lib/types';
import { videoIdOf } from '@/lib/youtube-save';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { useYouTubeSaveStore } from '@/stores/useYouTubeSaveStore';

/** Save to phone for search results: start, cancel, and which videos are saved. */
export function useYouTubeSave() {
  const saves = useYouTubeSaveStore(s => s.saves);
  const cancel = useYouTubeSaveStore(s => s.cancel);
  const clearFailed = useYouTubeSaveStore(s => s.clearFailed);
  const library = usePlayerStore(s => s.library);

  /** Video ids already in the library. */
  const savedIds = useMemo(
    () => new Set(library.map(track => videoIdOf(track.id)).filter(id => id !== null)),
    [library]
  );

  const save = useCallback((result: SearchResult) => {
    // Saving works without the permission; only its notification needs it.
    requestNotificationsOnce();
    return useYouTubeSaveStore.getState().save(result);
  }, []);

  return { saves, savedIds, save, cancel, clearFailed };
}
