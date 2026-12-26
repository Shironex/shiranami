import type { SQLiteDatabase } from 'expo-sqlite';
import type { YouTubeSave } from '@/modules/youtube-audio';

/**
 * The library side of saving a YouTube song. The native module downloads it
 * (modules/youtube-audio), also while the app is closed, into the tracks folder
 * as `yt-<videoId>.<ext>`. Once JavaScript runs again the finished song becomes
 * a `tracks` row with source 'youtube'. The row id is `yt-<videoId>`, the same
 * id a streamed result plays under, so one video is saved at most once and a
 * saved one plays from the phone.
 */

/** The library row id for a video, also used while it streams. */
export function youtubeTrackId(videoId: string): string {
  return `yt-${videoId}`;
}

/** YouTube's cover of a video, for a song that is still on its way. */
export function coverUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

/** The video id behind a library row, or null when the song is not from YouTube. */
export function videoIdOf(trackId: string): string | null {
  return trackId.startsWith('yt-') ? trackId.slice(3) : null;
}

const fileUri = (path: string) => `file://${path}`;

/** Writes the row of a finished save. Running it twice changes nothing. */
export async function addSavedTrack(
  db: Pick<SQLiteDatabase, 'runAsync'>,
  save: YouTubeSave
): Promise<void> {
  if (!save.file) throw new Error('the save has no file');
  await db.runAsync(
    `INSERT INTO tracks (id, file_path, title, artist, album, duration, album_art, file_size,
       source, missing)
     VALUES (?, ?, ?, ?, 'YouTube', ?, ?, ?, 'youtube', 0)
     ON CONFLICT(id) DO UPDATE SET file_path = excluded.file_path, title = excluded.title,
       artist = excluded.artist, duration = excluded.duration, album_art = excluded.album_art,
       file_size = excluded.file_size, missing = 0, updated_at = datetime('now')`,
    [
      youtubeTrackId(save.id),
      fileUri(save.file),
      save.title,
      save.uploader,
      save.duration > 0 ? save.duration : null,
      save.cover && fileUri(save.cover),
      save.total,
    ]
  );
}
