import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSetLyricsContentMutation } from '@/hooks/queries/useLyricsRepair';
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
  // Null until the user chooses: timed lyrics open on timing, anything else on
  // search.
  const [chosen, setChosen] = useState<LyricsRepairView | null>(null);
  const view = chosen ?? (lyrics.isLoading || lyrics.synced?.length ? 'timing' : 'search');

  const viewsRef = useRef<HTMLDivElement>(null);

  return {
    t,
    track,
    lyrics,
    view,
    statusLabel: t(STATUS_KEY[lyrics.choice]),
    isSaving: content.isPending,
    onViewChange: setChosen,
    viewsRef,
    onPicked: () => {
      setChosen('timing');
      // The pressed result unmounts; keep the keyboard on the view it opened.
      viewsRef.current?.querySelector('button')?.focus();
    },
    onBackToAuto: () => content.mutate({ choice: 'auto' }),
    onSetNone: () => content.mutate({ choice: 'none' }),
    onClose: close,
  };
}
