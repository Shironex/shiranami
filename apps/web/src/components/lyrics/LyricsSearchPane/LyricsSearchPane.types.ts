import type { useTranslation } from 'react-i18next';
import type { LyricsCandidate } from '@/hooks/queries/useLyricsSearch';
import type { useTrackLyrics } from '@/hooks/useTrackLyrics';
import type { Track } from '@/stores/types';

export interface ILyricsSearchPaneProps {
  readonly track: Track;
  readonly lyrics: ReturnType<typeof useTrackLyrics>;
  /** The song's lyrics are being changed. */
  readonly isSaving: boolean;
  readonly onPick: (candidate: LyricsCandidate) => void;
}

export interface ILyricsResult {
  readonly candidate: LyricsCandidate;
  readonly heading: string;
  readonly actionLabel: string;
  /** Length, how it compares with this song, and the album. */
  readonly details: string;
  readonly kind: string;
  readonly preview: string;
  /** These are the words the user picked for the song. */
  readonly inUse: boolean;
}

export interface ILyricsSearchPaneView {
  readonly t: ReturnType<typeof useTranslation>['t'];
  readonly title: string;
  readonly artist: string;
  readonly canSearch: boolean;
  readonly isSearching: boolean;
  readonly isError: boolean;
  /** Null until a search has answered. */
  readonly results: readonly ILyricsResult[] | null;
  readonly isSaving: boolean;
  readonly onTitleChange: (value: string) => void;
  readonly onArtistChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onPick: (candidate: LyricsCandidate) => void;
}
