import { useEffect } from 'react';
import { useSQLiteContext } from 'expo-sqlite';
import { countsAsPlay, recordPlay } from '@/lib/history';
import { usePlayerStore, type PlayerStore } from '@/stores/usePlayerStore';

/** Whether the current track sounds, rather than waits to be loaded. */
function isHeard({ isPlaying, isLoading, isCued }: PlayerStore): boolean {
  return isPlaying && !isLoading && !isCued;
}

/**
 * Writes a history entry when a track that played long enough is left
 * (skipped, finished, replaced, or left after it broke off). Radio is not
 * recorded, nor a restored track that was never played in this run.
 */
export function useRecordPlays(): void {
  const db = useSQLiteContext();
  useEffect(() => {
    let last = usePlayerStore.getState();
    // Not `isCued`: a track that broke off is cued as well, but it was heard.
    let heard = isHeard(last);
    return usePlayerStore.subscribe(state => {
      const previous = last;
      last = state;
      const track = previous.currentTrack;
      if (state.currentTrack?.id === track?.id) {
        heard ||= isHeard(state);
        return;
      }
      const wasHeard = heard;
      heard = isHeard(state);
      if (!track || track.isLive || !wasHeard) return;
      if (countsAsPlay(previous.currentTime, previous.duration)) {
        recordPlay(db, track.id, previous.currentTime, previous.duration).catch(() => undefined);
      }
    });
  }, [db]);
}
