import { useMemo } from 'react';
import { useLyricsQuery, type LyricLine } from '@/hooks/queries/useLyrics';
import { useLyricsRepairQuery } from '@/hooks/queries/useLyricsRepair';
import { shiftLines } from '@/lib/lyrics';
import type { Track } from '@/stores/types';

/**
 * One track's lyrics as they should be shown: the fetched result with the
 * user's timing shift applied. The one place the shift happens, so every
 * surface, seek and karaoke timing included, agrees.
 */
export function useTrackLyrics(track: Track | null) {
  const query = useLyricsQuery(
    track?.id ?? null,
    track?.title ?? '',
    track?.artist ?? '',
    track?.album,
    track?.duration,
    track?.filePath
  );
  const repair = useLyricsRepairQuery(track?.id ?? null).data;
  const offsetMs = repair?.offsetMs ?? 0;
  const raw: LyricLine[] | null = query.data?.synced ?? null;
  const synced = useMemo(() => shiftLines(raw, offsetMs), [raw, offsetMs]);

  return {
    synced,
    plain: query.data?.plain ?? null,
    source: query.data?.source ?? null,
    choice: repair?.choice ?? 'auto',
    offsetMs,
    searchTitle: repair?.searchTitle,
    searchArtist: repair?.searchArtist,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
  };
}
