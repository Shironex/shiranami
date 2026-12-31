import { useQuery } from '@tanstack/react-query';
import type { LyricsCandidate } from '@shiranami/contracts';

export type { LyricsCandidate } from '@shiranami/contracts';

export const lyricsSearchKey = (title: string, artist: string) =>
  ['lyrics-search', title, artist] as const;

/**
 * The manual search. The terms are the query key, so a slow answer to earlier
 * terms can never replace the answer to newer ones.
 */
export function useLyricsSearchQuery(terms: { title: string; artist: string } | null) {
  return useQuery({
    queryKey: lyricsSearchKey(terms?.title ?? '', terms?.artist ?? ''),
    queryFn: async (): Promise<LyricsCandidate[]> =>
      (await window.electronAPI?.lyrics?.repairSearch?.(terms!.title, terms!.artist)) ?? [],
    enabled: terms !== null,
    retry: false,
    // Offline must reach the error state rather than wait forever.
    networkMode: 'always',
  });
}
