import { useCallback } from 'react';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { LyricsChoice, LyricsRepair } from '@shiranami/contracts';
import { clampLyricsOffset } from '@/lib/lyrics';
import { logger } from '@/lib/logger';
import i18n from '@/lib/i18n';

export type { LyricsChoice, LyricsRepair } from '@shiranami/contracts';

const NO_REPAIR: LyricsRepair = { choice: 'auto', offsetMs: 0, searchTitle: '', searchArtist: '' };

export const lyricsRepairKeys = {
  track: (trackId: string) => ['lyrics-repair', trackId] as const,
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

interface LyricsContent {
  choice: LyricsChoice;
  syncedLrc?: string | null;
  plain?: string | null;
}

function reportSaveFailure(message: string, error: unknown) {
  logger.error(message, error);
  toast.error(i18n.t('repair.saveFailed', { ns: 'lyrics' }), { id: 'lyrics-repair-error' });
}

// Content and offset writes of one track run in the order they were asked for,
// so an earlier offset can never land on a newer pick.
const repairScope = (trackId: string) => ({ id: `lyrics-repair-${trackId}` });
const contentKey = (trackId: string) => ['lyrics-content', trackId] as const;

/** Whether this track's lyrics are being changed, so its offset must wait. */
export function useLyricsContentSaving(trackId: string): boolean {
  return useIsMutating({ mutationKey: contentKey(trackId) }) > 0;
}

/** Change which lyrics a track shows. The offset starts again at zero. */
export function useSetLyricsContentMutation(trackId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: contentKey(trackId),
    scope: repairScope(trackId),
    mutationFn: async ({ choice, syncedLrc, plain }: LyricsContent) => {
      await window.electronAPI.lyrics.repairSetContent?.(trackId, choice, syncedLrc, plain);
    },
    networkMode: 'always',
    onSuccess: (_data, { choice }) => {
      queryClient.setQueryData<LyricsRepair>(lyricsRepairKeys.track(trackId), previous => ({
        ...(previous ?? NO_REPAIR),
        choice,
        offsetMs: 0,
      }));
      // Cancel first: a fetch started before the change must not land after it.
      // Not awaited: the refetch may go to the network, and the save is done.
      void queryClient
        .cancelQueries({ queryKey: ['lyrics', trackId] })
        .then(() => queryClient.resetQueries({ queryKey: ['lyrics', trackId] }));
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
    scope: repairScope(trackId),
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
