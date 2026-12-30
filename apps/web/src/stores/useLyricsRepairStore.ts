import { create } from 'zustand';
import type { Track } from '@/stores/types';

interface LyricsRepairState {
  /** The song being repaired, or null when the dialog is closed. */
  track: Track | null;
  open: (track: Track) => void;
  close: () => void;
}

/**
 * Which song the lyrics repair dialog is open for. Held apart from the playing
 * track, so a song ending mid-search does not swap the dialog's subject.
 */
export const useLyricsRepairStore = create<LyricsRepairState>()(set => ({
  track: null,
  open: track => set({ track }),
  close: () => set({ track: null }),
}));
