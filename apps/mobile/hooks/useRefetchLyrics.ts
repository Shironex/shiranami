import { useEffect, useRef, useState } from 'react';
import { useSQLiteContext } from 'expo-sqlite';
import { refetchLyrics, type LyricsSong } from '@/lib/lyrics';

const LABEL = {
  idle: 'Refetch lyrics',
  busy: 'Looking for lyrics',
  none: 'No lyrics for this song',
  failed: 'Could not fetch lyrics. Try again',
} as const;

/**
 * The "Refetch lyrics" action of one song. Its label reports what happened;
 * `onFound` runs when new lyrics arrived while the action is still on screen.
 */
export function useRefetchLyrics(onFound: () => void) {
  const db = useSQLiteContext();
  const [state, setState] = useState<keyof typeof LABEL>('idle');
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refetch = async (song: LyricsSong) => {
    if (busy.current) return;
    busy.current = true;
    setState('busy');
    const outcome = await refetchLyrics(db, song);
    busy.current = false;
    if (!mounted.current) return;
    if (outcome === 'found') onFound();
    else setState(outcome);
  };

  return { label: LABEL[state], refetch };
}
