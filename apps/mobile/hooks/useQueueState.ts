import { useEffect, useState } from 'react';
import type { SQLiteDatabase } from 'expo-sqlite';
import { useSQLiteContext } from 'expo-sqlite';
import { useLastPlayedStore } from '@/lib/last-played';
import { loadQueue, queueCursor, queueLists, resolveQueue, saveQueue } from '@/lib/queue-state';
import { usePlayerStore, type PlayerStore } from '@/stores/usePlayerStore';

/** Writes the queue whenever it really changes; position ticks do not count. */
function keepQueueSaved(db: SQLiteDatabase, writeNow: boolean): () => void {
  let previous = usePlayerStore.getState();
  let savedLists = writeNow ? '' : JSON.stringify(queueLists(previous));
  let writes = Promise.resolve();

  const write = (state: PlayerStore, listsMayDiffer: boolean) => {
    const cursor = queueCursor(state);
    const lists = listsMayDiffer ? queueLists(state) : null;
    const json = lists ? JSON.stringify(lists) : savedLists;
    const changed = lists !== null && json !== savedLists;
    savedLists = json;
    // In order, so an older write never lands after a newer one.
    writes = writes
      .then(() => saveQueue(db, cursor, changed ? lists : undefined))
      .catch(() => {
        // Write the lists again with the next change.
        savedLists = '';
      });
  };

  if (writeNow) write(previous, true);

  return usePlayerStore.subscribe(state => {
    const before = previous;
    // Radio is not a queue to restore: the last library queue stays saved,
    // also when the station is closed.
    if (state.currentTrack?.isLive) {
      previous = state;
      return;
    }
    if (before.currentTrack?.isLive && state.queue.length === 0) return;
    previous = state;
    const listsMayDiffer =
      !savedLists ||
      before.currentTrack?.isLive ||
      state.queue !== before.queue ||
      state.originalQueue !== before.originalQueue ||
      state.queueSource !== before.queueSource;
    const cursorMoved =
      state.queueIndex !== before.queueIndex ||
      state.isShuffled !== before.isShuffled ||
      state.repeatMode !== before.repeatMode;
    if (listsMayDiffer || cursorMoved) write(state, !!listsMayDiffer);
  });
}

/**
 * Restores the queue of the last run, paused, then keeps it saved. Waits for
 * the library and the saved position. Returns whether the restore is done, so
 * launcher shortcuts act on the restored queue and are not overwritten by it.
 */
export function useQueueState(libraryLoaded: boolean): boolean {
  const db = useSQLiteContext();
  const lastLoaded = useLastPlayedStore(s => s.loaded);
  const [restored, setRestored] = useState(false);
  const ready = libraryLoaded && lastLoaded;

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    let unsubscribe = () => {};
    loadQueue(db)
      .catch(() => null)
      .then(saved => {
        if (cancelled) return;
        const player = usePlayerStore.getState();
        // Something the user already started wins over the saved queue.
        const busy = !!player.currentTrack || player.queue.length > 0;
        let writeNow = busy && !player.currentTrack?.isLive;
        if (saved && !busy) {
          const last = useLastPlayedStore.getState().track;
          const next = resolveQueue(saved, player.library, last);
          player.restoreQueue(next);
          // Skipped songs are dropped from storage too. A restore that found
          // nothing writes nothing, in case the library failed to load.
          writeNow = next.queue.length > 0 && next.queue.length < saved.queue.length;
        }
        unsubscribe = keepQueueSaved(db, writeNow);
        setRestored(true);
      });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [db, ready]);

  return restored;
}
