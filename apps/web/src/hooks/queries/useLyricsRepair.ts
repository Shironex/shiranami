import { useCallback } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { LyricsCandidate, LyricsChoice, LyricsRepair } from '@shiranami/contracts';
import { clampLyricsOffset } from '@/lib/lyrics';
import { logger } from '@/lib/logger';
import i18n from '@/lib/i18n';

export type { LyricsCandidate, LyricsChoice, LyricsRepair } from '@shiranami/contracts';

const NO_REPAIR: LyricsRepair = { choice: 'auto', offsetMs: 0, searchTitle: '', searchArtist: '' };

export const lyricsRepairKeys = {
  track: (trackId: string) => ['lyrics-repair', trackId] as const,
  search: (title: string, artist: string) => ['lyrics-search', title, artist] as const,
};

export function useLyricsRepairQuery(trackId: string | null) {
  return useQuery({
    queryKey: lyricsRepairKeys.track(trackId!),
    queryFn: async (): Promise<LyricsRepair> =>
      (await window.electronAPI?.lyrics?.repairGet?.(trackId!)) ?? NO_REPAIR,
    enabled: !!trackId,
    staleTime: Infinity,
    networkMode: 'always',
  });
}

/**
 * The manual search. The terms are the query key, so a slow answer to earlier
 * terms can never replace the answer to newer ones.
 */
export function useLyricsSearchQuery(terms: { title: string; artist: string } | null) {
  return useQuery({
    queryKey: lyricsRepairKeys.search(terms?.title ?? '', terms?.artist ?? ''),
    queryFn: async (): Promise<LyricsCandidate[]> =>
      (await window.electronAPI?.lyrics?.repairSearch?.(terms!.title, terms!.artist)) ?? [],
    enabled: terms !== null,
    retry: false,
    // Offline must reach the error state rather than wait forever.
    networkMode: 'always',
  });
}

interface LyricsContent {
  choice: LyricsChoice;
  syncedLrc?: string | null;
  plain?: string | null;
}

function reportSaveFailure(message: string, error: unknown) {
  logger.error(message, error);
  toast.error(i18n.t('repair.saveFailed', { ns: 'lyrics' }), { id: 'lyrics-repair-error' });
}

/** Change which lyrics a track shows. The offset starts again at zero. */
export function useSetLyricsContentMutation(trackId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ choice, syncedLrc, plain }: LyricsContent) => {
      await window.electronAPI.lyrics.repairSetContent?.(trackId, choice, syncedLrc, plain);
    },
    networkMode: 'always',
    onSuccess: async (_data, { choice }) => {
      queryClient.setQueryData<LyricsRepair>(lyricsRepairKeys.track(trackId), previous => ({
        ...(previous ?? NO_REPAIR),
        choice,
        offsetMs: 0,
      }));
      // Cancel first: a fetch started before the change must not land after it.
      await queryClient.cancelQueries({ queryKey: ['lyrics', trackId] });
      await queryClient.resetQueries({ queryKey: ['lyrics', trackId] });
    },
    onError: error => reportSaveFailure('Saving the lyrics choice failed', error),
  });
}

/**
 * Shift a track's timed lines. The cache moves first, so every lyrics surface
 * follows at once; writes are queued so the last press is the one stored.
 */
export function useLyricsOffset(trackId: string) {
  const queryClient = useQueryClient();
  const key = lyricsRepairKeys.track(trackId);

  const { mutate } = useMutation({
    mutationFn: async (offsetMs: number) => {
      await window.electronAPI.lyrics.repairSetOffset?.(trackId, offsetMs);
    },
    scope: { id: `lyrics-offset-${trackId}` },
    networkMode: 'always',
    onError: error => {
      reportSaveFailure('Saving the lyrics offset failed', error);
      void queryClient.invalidateQueries({ queryKey: lyricsRepairKeys.track(trackId) });
    },
  });

  const setOffset = useCallback(
    (offsetMs: number) => {
      const next = clampLyricsOffset(offsetMs);
      queryClient.setQueryData<LyricsRepair>(lyricsRepairKeys.track(trackId), previous => ({
        ...(previous ?? NO_REPAIR),
        offsetMs: next,
      }));
      mutate(next);
    },
    [mutate, queryClient, trackId]
  );

  /** Read from the cache, so quick presses add up before React re-renders. */
  const stepOffset = useCallback(
    (deltaMs: number) => {
      const current = queryClient.getQueryData<LyricsRepair>(key)?.offsetMs ?? 0;
      setOffset(current + deltaMs);
    },
    [key, queryClient, setOffset]
  );

  return { setOffset, stepOffset };
}
