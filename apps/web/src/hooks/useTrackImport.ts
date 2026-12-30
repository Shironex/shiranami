import { useCallback } from 'react';
import { useLibraryStore } from '@/stores/useLibraryStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import type { Track } from '@/stores/types';
import { IS_ELECTRON } from '@/lib/platform';
import { mapDbTrackToTrack, type DbTrackRecord } from '@/lib/trackMapper';
import { logger } from '@/lib/logger';
import { queryClient } from '@/lib/queryClient';
import { libraryKeys } from '@/hooks/queries/useLibrary';

/** What importing the songs of one split video did. */
export interface TracksImported {
  added: number;
  failed: number;
}

/** Add a file to the library database, or return null when it is already there. */
async function createTrack(filePath: string): Promise<Track | null> {
  const { metadata } = await window.electronAPI.library.parseMetadata(filePath);

  const exists = await window.electronAPI.db.tracks.exists(filePath);
  if (exists) return null;

  const dbTrack = (await window.electronAPI.db.tracks.add({
    filePath,
    title: metadata.title,
    artist: metadata.artist,
    album: metadata.album,
    duration: metadata.duration,
    genre: metadata.genre ?? null,
    year: metadata.year ?? null,
    trackNumber: metadata.trackNumber ?? null,
    discNumber: metadata.discNumber ?? null,
    albumArt: metadata.albumArt ?? null,
  })) as DbTrackRecord;

  return mapDbTrackToTrack(dbTrack);
}

/**
 * Shared hook for importing downloaded audio files into the library.
 * Parses metadata, checks for duplicates, inserts into DB, and adds to the player store.
 */
export function useTrackImport() {
  const addToLibrary = useLibraryStore(s => s.addToLibrary);

  const show = useCallback(
    (tracks: Track[]) => {
      addToLibrary(tracks);
      usePlaybackStore.getState().enqueueTracks(tracks, 'last');
      queryClient.invalidateQueries({ queryKey: libraryKeys.all });
    },
    [addToLibrary]
  );

  /** Returns the created Track, or null if the track already exists. */
  const importTrack = useCallback(
    async (filePath: string): Promise<Track | null> => {
      if (!IS_ELECTRON) return null;
      const track = await createTrack(filePath);
      if (track) show([track]);
      return track;
    },
    [show]
  );

  /**
   * Import several files in order, showing them all at once. One that fails
   * does not stop the rest.
   */
  const importTracks = useCallback(
    async (filePaths: string[]): Promise<TracksImported> => {
      const tracks: Track[] = [];
      let failed = 0;
      for (const filePath of filePaths) {
        try {
          const track = await createTrack(filePath);
          if (track) tracks.push(track);
        } catch (err) {
          logger.error('[library] failed to import a song', err);
          failed++;
        }
      }
      if (tracks.length > 0) show(tracks);
      return { added: tracks.length, failed };
    },
    [show]
  );

  return { importTrack, importTracks };
}
