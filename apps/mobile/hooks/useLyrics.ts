import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useSQLiteContext } from 'expo-sqlite';
import { cachedLyrics, loadLyrics, lyricsKey, NO_LYRICS, subscribeLyrics } from '@/lib/lyrics';
import { activeLyricIndex } from '@/lib/lyrics-sync';

export type { LyricLine, LyricsResult } from '@/lib/lyrics';

export function useLyrics(title?: string, artist?: string, album?: string, duration?: number) {
  const db = useSQLiteContext();
  const key = lyricsKey(title, artist);
  // Read by key, so a render for a new song never shows, highlights or seeks
  // with the lines of the song before; a refetch shows up here too.
  const cached = useSyncExternalStore(subscribeLyrics, () => (key ? cachedLyrics(key) : undefined));
  // The song whose lookup ended last, with or without a result, so an
  // uncached song counts as loading from its first render.
  const [settled, setSettled] = useState<string | null>(null);
  const requestRef = useRef(0);
  const latestKey = useRef(key);
  latestKey.current = key;

  // Coming back to a song whose lookup failed counts as loading again.
  useEffect(() => () => setSettled(null), [key]);

  useEffect(() => {
    const reqId = ++requestRef.current;
    if (!key || !title || !artist || cachedLyrics(key)) return;

    loadLyrics(db, key, { title, artist, album, duration })
      // Nothing is remembered, so the song is asked for again next time.
      .catch(() => undefined)
      .then(() => {
        // A newer request for the same song (its duration or album arrived)
        // may never answer, so any answer for the song on screen ends loading.
        if (reqId === requestRef.current || key === latestKey.current) setSettled(key);
      });
  }, [db, key, title, artist, album, duration]);

  const lyrics = cached ?? NO_LYRICS;
  const loading = !!key && !cached && settled !== key;

  const getActiveLine = useCallback(
    (currentTime: number): number => activeLyricIndex(lyrics.synced, currentTime),
    [lyrics.synced]
  );

  return { lyrics, loading, getActiveLine };
}
