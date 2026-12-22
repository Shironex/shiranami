import { useCallback, useState } from 'react';
import type { SearchResult } from '@/lib/types';
import { trackErrorLine } from '@/lib/youtube-copy';
import { youtubeTrackId } from '@/lib/youtube-save';
import { openStream, youtubeFailure } from '@/modules/youtube-audio';
import { usePlayerStore, type Track } from '@/stores/usePlayerStore';

/** Plays a search result: from the phone when it is saved, otherwise straight from YouTube. */
export function useYouTubeStream() {
  const [streaming, setStreaming] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ id: string; message: string } | null>(null);
  const playFromList = usePlayerStore(s => s.playFromList);

  const streamResult = useCallback(
    async (result: SearchResult) => {
      const id = youtubeTrackId(result.id);
      setFailed(null);
      const player = usePlayerStore.getState();
      if (player.currentTrack?.id === id && player.error) {
        // It broke off: go on from there instead of starting over.
        player.play();
        return;
      }
      const saved = player.library.find(track => track.id === id);
      if (saved) {
        playFromList([saved], 0, 'YouTube');
        return;
      }
      setStreaming(result.id);
      try {
        const track: Track = {
          id,
          title: result.title,
          artist: result.uploader,
          album: 'YouTube',
          duration: result.duration,
          filePath: await openStream(result.id),
          albumArt: result.thumbnail || undefined,
        };
        playFromList([track], 0, 'YouTube');
      } catch (error) {
        setFailed({ id: result.id, message: trackErrorLine(youtubeFailure(error)) });
      } finally {
        setStreaming(null);
      }
    },
    [playFromList]
  );

  return { streamResult, streaming, failed };
}
