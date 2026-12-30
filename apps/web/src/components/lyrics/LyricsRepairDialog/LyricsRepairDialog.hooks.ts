import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type LyricsCandidate } from '@/hooks/queries/useLyricsSearch';
import {
  useLyricsContentSaving,
  useSetLyricsContentMutation,
} from '@/hooks/queries/useLyricsRepair';
import { useTrackLyrics } from '@/hooks/useTrackLyrics';
import { useLyricsRepairStore } from '@/stores/useLyricsRepairStore';
import type { ILyricsRepairDialogView, LyricsRepairView } from './LyricsRepairDialog.types';

const STATUS_KEY = {
  auto: 'repair.statusAuto',
  picked: 'repair.statusPicked',
  none: 'repair.statusNone',
} as const;

export function useLyricsRepairDialog(): ILyricsRepairDialogView {
  const { t } = useTranslation('lyrics');
  const track = useLyricsRepairStore(s => s.track);
  const close = useLyricsRepairStore(s => s.close);
  const lyrics = useTrackLyrics(track);
  const content = useSetLyricsContentMutation(track?.id ?? '');
  const isSaving = useLyricsContentSaving(track?.id ?? '');
  // Timed lyrics open on timing, anything else on search. Settled once the
  // lyrics are known, so that a change made here never swaps the pane by itself.
  const [view, setView] = useState<LyricsRepairView | null>(null);
  if (view === null && track && !lyrics.isLoading) {
    setView(lyrics.synced?.length ? 'timing' : 'search');
  }

  const viewsRef = useRef<HTMLDivElement>(null);
  // For an action whose own button goes away once it succeeds.
  const focusViews = () =>
    viewsRef.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();

  return {
    t,
    track,
    lyrics,
    view: view ?? 'timing',
    statusLabel: t(STATUS_KEY[lyrics.choice]),
    isSaving,
    onViewChange: setView,
    viewsRef,
    // The mutation belongs here: the search pane is gone once it succeeds.
    onPick: (candidate: LyricsCandidate) => {
      content.mutate(
        { choice: 'picked', syncedLrc: candidate.syncedLrc, plain: candidate.plain },
        {
          onSuccess: () => {
            setView('timing');
            // The pressed result unmounts; keep the keyboard on the view it opened.
            viewsRef.current?.querySelector('button')?.focus();
          },
        }
      );
    },
    onBackToAuto: () => content.mutate({ choice: 'auto' }, { onSuccess: focusViews }),
    onSetNone: () => content.mutate({ choice: 'none' }, { onSuccess: focusViews }),
    onClose: close,
  };
}
