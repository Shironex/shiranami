import type { useTranslation } from 'react-i18next';
import type { useTrackLyrics } from '@/hooks/useTrackLyrics';
import type { Track } from '@/stores/types';

export interface ILyricsTimingPaneProps {
  readonly track: Track;
  readonly lyrics: ReturnType<typeof useTrackLyrics>;
  /** The song's lyrics are being changed, so there is nothing to shift yet. */
  readonly isSaving: boolean;
}

export interface ILyricsTimingPaneView {
  readonly t: ReturnType<typeof useTranslation>['t'];
  /** This song is the one playing, so a line can be marked as starting now. */
  readonly isCurrent: boolean;
  readonly isPlaying: boolean;
  readonly activeLine: number;
  readonly offsetLabel: string;
  readonly steps: ReadonlyArray<{
    deltaMs: number;
    label: string;
    /** Signed seconds, for a window too short for four worded buttons. */
    shortLabel: string;
  }>;
  readonly onStep: (deltaMs: number) => void;
  readonly onReset: () => void;
  readonly onTogglePlay: () => void;
  readonly onReplay: () => void;
  /** Shift the lyrics so the line shown at `time` starts now. */
  readonly onLineStartsNow: (time: number) => void;
}
