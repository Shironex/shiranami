import type { RefObject } from 'react';
import type { useTranslation } from 'react-i18next';
import type { LyricsCandidate } from '@/hooks/queries/useLyricsSearch';
import type { useTrackLyrics } from '@/hooks/useTrackLyrics';
import type { Track } from '@/stores/types';

export type LyricsRepairView = 'timing' | 'search';

export interface ILyricsRepairDialogView {
  readonly t: ReturnType<typeof useTranslation>['t'];
  /** The song being repaired, or null when closed. */
  readonly track: Track | null;
  readonly lyrics: ReturnType<typeof useTrackLyrics>;
  readonly view: LyricsRepairView;
  readonly statusLabel: string;
  readonly isSaving: boolean;
  readonly viewsRef: RefObject<HTMLDivElement | null>;
  readonly onViewChange: (view: LyricsRepairView) => void;
  readonly onPick: (candidate: LyricsCandidate) => void;
  readonly onBackToAuto: () => void;
  readonly onSetNone: () => void;
  readonly onClose: () => void;
}
