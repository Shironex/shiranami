/**
 * Lyrics wire types — the single definition of the `lyrics:fetch` result
 * shape shared by the main-process resolver, the preload bridge, and the
 * renderer. Adding a source or reshaping the result starts here.
 */

/** Where resolved lyrics came from; null when nothing was found. */
export type LyricsSource = 'lrclib' | 'local-lrc' | 'local-txt' | 'embedded' | null;

export interface LyricLine {
  /** Seconds from track start. */
  time: number;
  text: string;
}

export interface LyricsResult {
  /** Timestamped lyrics, or null when only plain text (or nothing) is available. */
  synced: LyricLine[] | null;
  /** Plain (untimed) lyrics. */
  plain: string | null;
  source: LyricsSource;
}

/** Which lyrics a track shows: the source ladder, a picked result, or nothing. */
export type LyricsChoice = 'auto' | 'picked' | 'none';

export interface LyricsRepair {
  choice: LyricsChoice;
  /** Shift for timed lines in milliseconds, positive meaning later. */
  offsetMs: number;
  /** The track's title with upload noise removed. */
  searchTitle: string;
  /** The track's artist, or empty when the tags name none. */
  searchArtist: string;
}

/** One search result the user can pick. */
export interface LyricsCandidate {
  id: number;
  title: string;
  artist: string;
  album: string | null;
  durationSeconds: number | null;
  /** The timed LRC document, when the record has one. */
  syncedLrc: string | null;
  plain: string | null;
}
