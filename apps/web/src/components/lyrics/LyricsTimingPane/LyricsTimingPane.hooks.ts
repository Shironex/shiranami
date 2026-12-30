import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useLyricsOffset } from '@/hooks/queries/useLyricsRepair';
import { useActiveLineIndex } from '@/lib/lyrics';
import { currentTimeRef, usePlaybackStore } from '@/stores/usePlaybackStore';
import type { ILyricsTimingPaneProps, ILyricsTimingPaneView } from './LyricsTimingPane.types';

const STEPS_MS = [-500, -100, 100, 500] as const;
const REPLAY_SECONDS = 5;

export function useLyricsTimingPane({
  track,
  lyrics,
}: ILyricsTimingPaneProps): ILyricsTimingPaneView {
  const { t, i18n } = useTranslation('lyrics');
  const isCurrent = usePlaybackStore(s => s.currentTrack?.id === track.id);
  const isPlaying = usePlaybackStore(s => s.isPlaying);
  const togglePlay = usePlaybackStore(s => s.togglePlay);
  const seek = usePlaybackStore(s => s.seek);
  const playingLine = useActiveLineIndex(lyrics.synced);
  const { setOffset, stepOffset } = useLyricsOffset(track.id);
  const { offsetMs } = lyrics;

  const seconds = (ms: number) =>
    (Math.abs(ms) / 1000).toLocaleString(i18n.language, { maximumFractionDigits: 1 });

  const onLineStartsNow = useCallback(
    (time: number) => {
      // `time` already carries the current shift.
      const untouched = time * 1000 - offsetMs;
      // The ref moves every frame; the store only a few times a second.
      setOffset(currentTimeRef.current * 1000 - untouched);
    },
    [offsetMs, setOffset]
  );

  return {
    t,
    isCurrent,
    isPlaying,
    activeLine: isCurrent ? playingLine : -1,
    offsetLabel:
      offsetMs === 0
        ? t('repair.offsetNone')
        : t(offsetMs > 0 ? 'repair.offsetLater' : 'repair.offsetEarlier', {
            seconds: seconds(offsetMs),
          }),
    steps: STEPS_MS.map(deltaMs => ({
      deltaMs,
      label: t(deltaMs > 0 ? 'repair.later' : 'repair.earlier', { seconds: seconds(deltaMs) }),
      shortLabel: t('repair.shortStep', {
        sign: deltaMs > 0 ? '+' : '-',
        seconds: seconds(deltaMs),
      }),
    })),
    onStep: stepOffset,
    onReset: () => setOffset(0),
    onTogglePlay: togglePlay,
    onReplay: () => seek(Math.max(0, currentTimeRef.current - REPLAY_SECONDS)),
    onLineStartsNow,
  };
}
