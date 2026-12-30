import type { Track } from '@/stores/types';

export interface IFixLyricsButtonProps {
  /** A small header icon, or the labelled action under an empty lyrics pane. */
  readonly variant?: 'icon' | 'empty';
  readonly className?: string;
}

export interface IFixLyricsButtonView {
  /** The playing library track, or null when there is nothing to repair. */
  readonly track: Track | null;
  readonly label: string;
  /** Explains an empty pane the user caused themselves. */
  readonly hint: string | null;
  readonly onOpen: () => void;
}
