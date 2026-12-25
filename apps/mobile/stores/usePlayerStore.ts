import { create } from 'zustand';

export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  filePath: string;
  albumArt?: string;
  genre?: string | null;
  year?: number | null;
  trackNumber?: number | null;
  isFavorite?: boolean;
  playCount?: number;
  /** A live stream (internet radio): no duration and no seeking. */
  isLive?: boolean;
  /** When the file was imported, as SQLite `datetime('now')` text. */
  addedAt?: string;
}

/** A queue slot taken out by `removeTracks`, so an undo can put it back. */
export interface RemovedQueueEntry {
  index: number;
  track: Track;
}

export type RepeatMode = 'off' | 'all' | 'one';

/**
 * What the store needs from the audio engine. The playback service attaches
 * the real player at app start; tests attach a fake. Without one the store
 * still tracks the queue, it just has nothing to drive.
 */
export interface PlayerTransport {
  load: (track: Track) => void;
  play: () => void;
  pause: () => void;
  seekTo: (seconds: number) => void;
  stop: () => void;
  /** Output level, 0 to 1 (user volume times the sleep fade). */
  setVolume: (level: number) => void;
}

/** Player state as the audio engine reports it. */
export interface PlaybackSnapshot {
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
}

/** Going back within this many seconds of a track's start goes to the previous track. */
export const RESTART_THRESHOLD_SECONDS = 3;

/** A resumed track that reports less than this has not reached its saved spot yet. */
const RESUME_START_SECONDS = 1;

/** An engine this close behind the saved spot goes on from where it is. */
const RESUME_SLACK_SECONDS = 3;

interface PlayerState {
  library: Track[];
  currentTrack: Track | null;
  queue: Track[];
  /** The queue in the order it was given, so turning shuffle off restores it. */
  originalQueue: Track[];
  queueIndex: number;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  isMuted: boolean;
  isShuffled: boolean;
  repeatMode: RepeatMode;
  isLoading: boolean;
  error: string | null;
  /** Where the queue came from, for "Playing from Library". */
  queueSource: string;
  /** Sleep timer fade, multiplied into the output level. 1 means no fade. */
  fade: number;
  /** Pause when the current track ends instead of moving on (sleep timer). */
  stopAfterCurrent: boolean;
  /**
   * Goes up on every jump in the position: a seek, or repeat one starting the
   * song over. Time-synced UI (the karaoke lyric fill) restarts on it, since a
   * jump inside the same lyric line changes nothing else it watches.
   */
  seekCount: number;
  /**
   * The engine has nothing loaded for the current track: it was restored from
   * the last run, or broke off with an error. The next play loads it.
   */
  isCued: boolean;
  /** Where to seek once the loaded track reports its duration. */
  resumeAt: number | null;
}

/** A queue read back from the last run. */
export interface RestoredQueue {
  queue: Track[];
  originalQueue: Track[];
  queueIndex: number;
  queueSource: string;
  isShuffled: boolean;
  repeatMode: RepeatMode;
  /** Seconds into the current track. */
  position: number;
}

interface PlayerActions {
  play: () => void;
  pause: () => void;
  togglePlay: () => void;
  stop: () => void;
  next: () => void;
  previous: () => void;
  seek: (time: number) => void;
  /** Seeks relative to the current position, clamped to the start and the duration. */
  seekBy: (seconds: number) => void;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
  setLibrary: (tracks: Track[]) => void;
  addToLibrary: (tracks: Track[]) => void;
  removeFromLibrary: (trackIds: string[]) => void;
  /**
   * Takes songs out of the library and the queue. When the playing song is one
   * of them, playback moves to the next song that is left, or stops if none is.
   * Returns the queue slots it removed.
   */
  removeTracks: (trackIds: string[]) => RemovedQueueEntry[];
  /** Puts back slots from `removeTracks`, at their old positions, without touching playback. */
  restoreQueueEntries: (entries: RemovedQueueEntry[]) => void;
  /** Plays `tracks[startIndex]` and queues the rest of the list after it. */
  playFromList: (tracks: Track[], startIndex?: number, source?: string) => void;
  /** Turns shuffle on and plays the list from a random track. */
  playShuffled: (tracks: Track[], source?: string, random?: () => number) => void;
  /** Jumps to a track already in the queue. */
  playIndex: (index: number) => void;
  setFade: (level: number) => void;
  setStopAfterCurrent: (stop: boolean) => void;
  setQueue: (tracks: Track[], startIndex?: number) => void;
  addToQueue: (tracks: Track[]) => void;
  playNext: (track: Track) => void;
  removeFromQueue: (index: number) => void;
  reorderQueue: (fromIndex: number, toIndex: number) => void;
  clearQueue: () => void;
  /** Drops everything after the current track; the current one keeps playing. */
  clearUpNext: () => void;
  toggleFavorite: (trackId: string) => void;
  incrementTrackPlayCount: (trackId: string) => void;
  toggleShuffle: () => void;
  cycleRepeatMode: () => void;
  /** Puts back a saved queue, paused, without touching the engine. */
  restoreQueue: (saved: RestoredQueue) => void;
  _syncPlayback: (snapshot: PlaybackSnapshot) => void;
  _setError: (error: string | null) => void;
  _onTrackEnd: () => void;
}

export type PlayerStore = PlayerState & PlayerActions;

let transport: PlayerTransport | null = null;

/** Output level the engine should play at: the user volume times the sleep fade. */
function outputLevel(state: Pick<PlayerState, 'volume' | 'fade'>): number {
  return state.volume * state.fade;
}

/**
 * Connects the audio engine. Returns a function that disconnects it. The
 * engine starts at its own default level, so the store's level is applied
 * right away and the two agree from the first sample.
 */
export function attachTransport(next: PlayerTransport): () => void {
  transport = next;
  next.setVolume(outputLevel(usePlayerStore.getState()));
  return () => {
    if (transport === next) transport = null;
  };
}

export function shuffleArray<T>(arr: T[], random: () => number = Math.random): T[] {
  const shuffled = [...arr];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

/** The current track first, the rest of the queue shuffled after it. */
function shuffledAround(queue: Track[], current: Track | null): Track[] {
  if (!current) return shuffleArray(queue);
  return [current, ...shuffleArray(queue.filter(t => t.id !== current.id))];
}

/**
 * Order of the live queue to restore when shuffle turns off, as positions in
 * `queue`. Tracks follow their order in `original`; each `original` entry
 * takes the next unclaimed live copy with the same id, so tracks removed
 * while shuffled stay gone and the live copies (with fresh favorite and play
 * count) are kept. Live tracks `original` never had (added with play next)
 * go at the end, in queue order.
 */
function unshuffledOrder(original: Track[], queue: Track[]): number[] {
  const unclaimed = new Map<string, number[]>();
  queue.forEach((t, i) => {
    const positions = unclaimed.get(t.id);
    if (positions) positions.push(i);
    else unclaimed.set(t.id, [i]);
  });

  const order: number[] = [];
  const claimed = new Set<number>();
  for (const t of original) {
    const position = unclaimed.get(t.id)?.shift();
    if (position === undefined) continue;
    order.push(position);
    claimed.add(position);
  }
  queue.forEach((_, i) => {
    if (!claimed.has(i)) order.push(i);
  });
  return order;
}

export const usePlayerStore = create<PlayerStore>((set, get) => {
  /** Whether the seek to `resumeAt` was already asked for. */
  let resumeSeekSent = false;
  /** Whether the engine has reported standing still since the track broke off. */
  let stoppedSinceError = false;
  /** Whether it broke off before it got back to its saved spot, which the engine then lacks. */
  let brokeBeforeSpot = false;

  const loadAndPlay = (track: Track) => {
    transport?.load(track);
    transport?.setVolume(outputLevel(get()));
    transport?.play();
  };

  /** Makes `queue[index]` the current track and starts it. */
  const startAt = (queue: Track[], index: number, extra: Partial<PlayerState> = {}) => {
    const track = queue[index] ?? null;
    set({
      ...extra,
      queue,
      queueIndex: track ? index : -1,
      currentTrack: track,
      currentTime: 0,
      duration: track && !track.isLive ? track.duration : 0,
      isPlaying: track !== null,
      isLoading: track !== null,
      error: null,
      isCued: false,
      resumeAt: null,
    });
    if (track) {
      loadAndPlay(track);
    } else {
      transport?.stop();
    }
  };

  /** Makes `queue[index]` the current track, paused and not yet loaded. */
  const cue = (queue: Track[], index: number, position: number) => {
    const track = queue[index] ?? null;
    set({
      queue,
      queueIndex: track ? index : -1,
      currentTrack: track,
      currentTime: track ? position : 0,
      duration: track?.duration ?? 0,
      isPlaying: false,
      isLoading: false,
      error: null,
      isCued: track !== null,
      resumeAt: null,
    });
  };

  /**
   * Another track takes the current one's place because that one left the
   * queue. It plays if the old one did; a restored queue that was never played
   * stays unloaded.
   */
  const replaceCurrent = (queue: Track[], index: number) => {
    const { isPlaying, isCued, error } = get();
    if (isCued && !isPlaying) {
      // The engine still holds a track that broke off, and the lock screen could start it again.
      if (error !== null) transport?.stop();
      cue(queue, index, 0);
      return;
    }
    startAt(queue, index);
    if (!isPlaying) get().pause();
  };

  /** Moves to `index` when the user skips or a track ends; `null` means the queue is done. */
  const advanceTo = (index: number | null) => {
    const { queue } = get();
    if (index === null) {
      transport?.pause();
      transport?.seekTo(0);
      set({ isPlaying: false, currentTime: 0 });
      return;
    }
    startAt(queue, index);
  };

  const nextIndex = (): number | null => {
    const { queue, queueIndex, repeatMode } = get();
    if (queue.length === 0) return null;
    if (queueIndex + 1 < queue.length) return queueIndex + 1;
    return repeatMode === 'all' ? 0 : null;
  };

  return {
    library: [],
    currentTrack: null,
    queue: [],
    originalQueue: [],
    queueIndex: -1,
    isPlaying: false,
    currentTime: 0,
    duration: 0,
    volume: 0.8,
    isMuted: false,
    isShuffled: false,
    repeatMode: 'off',
    isLoading: false,
    error: null,
    queueSource: 'Library',
    fade: 1,
    stopAfterCurrent: false,
    seekCount: 0,
    isCued: false,
    resumeAt: null,

    play: () => {
      const { currentTrack, isCued, currentTime } = get();
      if (!currentTrack) return;
      if (isCued && transport) {
        resumeSeekSent = false;
        set({
          isPlaying: true,
          isLoading: true,
          error: null,
          isCued: false,
          resumeAt: currentTime > 0 ? currentTime : null,
        });
        loadAndPlay(currentTrack);
        return;
      }
      set({ isPlaying: true });
      transport?.play();
    },
    pause: () => {
      set({ isPlaying: false });
      transport?.pause();
    },
    togglePlay: () => (get().isPlaying ? get().pause() : get().play()),
    stop: () => {
      set({ isPlaying: false, currentTime: 0 });
      transport?.stop();
    },

    next: () => {
      if (get().queue.length === 0) return;
      advanceTo(nextIndex());
    },

    previous: () => {
      const { queue, queueIndex, currentTime, currentTrack, repeatMode } = get();
      if (queue.length === 0) return;

      const atStart = queueIndex === 0 && repeatMode !== 'all';
      if (currentTime > RESTART_THRESHOLD_SECONDS || currentTrack?.isLive || atStart) {
        get().seek(0);
        return;
      }
      startAt(queue, queueIndex > 0 ? queueIndex - 1 : queue.length - 1);
    },

    seek: (time: number) => {
      const { currentTrack, duration } = get();
      if (!currentTrack || currentTrack.isLive || !isFinite(time) || time < 0) return;
      const target = duration > 0 ? Math.min(time, duration) : time;
      set(s => ({
        currentTime: target,
        seekCount: s.seekCount + 1,
        // A seek before the track has loaded moves the spot to resume from.
        resumeAt: s.resumeAt === null ? null : target,
      }));
      transport?.seekTo(target);
    },

    seekBy: (seconds: number) => {
      const { currentTime } = get();
      get().seek(Math.max(0, currentTime + seconds));
    },

    setVolume: (volume: number) => {
      const next = Math.max(0, Math.min(1, volume));
      set({ volume: next, isMuted: false });
      transport?.setVolume(outputLevel(get()));
    },
    setFade: (level: number) => {
      const fade = Math.max(0, Math.min(1, level));
      if (fade === get().fade) return;
      set({ fade });
      transport?.setVolume(outputLevel(get()));
    },
    setStopAfterCurrent: stopAfterCurrent => set({ stopAfterCurrent }),
    toggleMute: () => set(s => ({ isMuted: !s.isMuted })),

    setLibrary: (tracks: Track[]) => set({ library: tracks }),
    addToLibrary: (tracks: Track[]) => set(s => ({ library: [...s.library, ...tracks] })),
    removeFromLibrary: (trackIds: string[]) => {
      const ids = new Set(trackIds);
      set(s => ({ library: s.library.filter(t => !ids.has(t.id)) }));
    },

    removeTracks: (trackIds: string[]) => {
      const ids = new Set(trackIds);
      const { queue, queueIndex, currentTrack, repeatMode } = get();
      const removed: RemovedQueueEntry[] = [];
      queue.forEach((track, index) => {
        if (ids.has(track.id)) removed.push({ index, track });
      });
      const keep = (t: Track) => !ids.has(t.id);
      const newQueue = queue.filter(keep);
      set(s => ({ library: s.library.filter(keep), originalQueue: s.originalQueue.filter(keep) }));

      if (!currentTrack || !ids.has(currentTrack.id)) {
        // The playing song stays; only its position moves up by what left before it.
        const before = removed.filter(e => e.index < queueIndex).length;
        set({ queue: newQueue, queueIndex: queueIndex < 0 ? queueIndex : queueIndex - before });
        return removed;
      }

      // Songs that left before the playing one shift the next one down.
      const nextAt = queue.slice(0, queueIndex).filter(keep).length;
      if (nextAt < newQueue.length) {
        replaceCurrent(newQueue, nextAt);
      } else if (repeatMode === 'all' && newQueue.length > 0) {
        replaceCurrent(newQueue, 0);
      } else {
        get().clearQueue();
      }
      return removed;
    },

    restoreQueueEntries: (entries: RemovedQueueEntry[]) => {
      const { currentTrack } = get();
      if (!currentTrack || entries.length === 0) return;
      const queue = [...get().queue];
      let queueIndex = get().queueIndex;
      const restored: Track[] = [];
      for (const { index, track } of [...entries].sort((a, b) => a.index - b.index)) {
        const at = Math.min(index, queue.length);
        queue.splice(at, 0, track);
        if (at <= queueIndex) queueIndex += 1;
        restored.push(track);
      }
      set(s => ({ queue, queueIndex, originalQueue: [...s.originalQueue, ...restored] }));
    },

    playFromList: (tracks: Track[], startIndex = 0, source = 'Library') => {
      const start = tracks[startIndex] ?? null;
      if (get().isShuffled && start) {
        startAt(shuffledAround(tracks, start), 0, { originalQueue: tracks, queueSource: source });
        return;
      }
      startAt(tracks, startIndex, { originalQueue: tracks, queueSource: source });
    },
    playShuffled: (tracks: Track[], source = 'Library', random = Math.random) => {
      if (tracks.length === 0) return;
      set({ isShuffled: true });
      get().playFromList(tracks, Math.floor(random() * tracks.length), source);
    },
    playIndex: (index: number) => {
      const { queue } = get();
      if (index < 0 || index >= queue.length) return;
      startAt(queue, index);
    },
    setQueue: (tracks: Track[], startIndex = 0) => get().playFromList(tracks, startIndex),

    addToQueue: (tracks: Track[]) =>
      set(s => ({
        queue: [...s.queue, ...tracks],
        originalQueue: [...s.originalQueue, ...tracks],
      })),

    playNext: (track: Track) => {
      const { queue, queueIndex } = get();
      const insertAt = queueIndex + 1;
      set({ queue: [...queue.slice(0, insertAt), track, ...queue.slice(insertAt)] });
    },

    removeFromQueue: (index: number) => {
      const { queue, queueIndex } = get();
      if (index < 0 || index >= queue.length) return;
      const newQueue = queue.filter((_, i) => i !== index);

      if (index === queueIndex) {
        if (newQueue.length === 0) {
          get().clearQueue();
          return;
        }
        replaceCurrent(newQueue, Math.min(index, newQueue.length - 1));
        return;
      }

      set({ queue: newQueue, queueIndex: index < queueIndex ? queueIndex - 1 : queueIndex });
    },

    reorderQueue: (fromIndex: number, toIndex: number) => {
      const { queue, queueIndex } = get();
      if (
        fromIndex === toIndex ||
        fromIndex < 0 ||
        fromIndex >= queue.length ||
        toIndex < 0 ||
        toIndex >= queue.length
      )
        return;

      const newQueue = [...queue];
      const [moved] = newQueue.splice(fromIndex, 1);
      newQueue.splice(toIndex, 0, moved);

      let newIndex = queueIndex;
      if (fromIndex === queueIndex) newIndex = toIndex;
      else if (fromIndex < queueIndex && toIndex >= queueIndex) newIndex = queueIndex - 1;
      else if (fromIndex > queueIndex && toIndex <= queueIndex) newIndex = queueIndex + 1;

      set({ queue: newQueue, queueIndex: newIndex });
    },

    clearUpNext: () => {
      const { queue, queueIndex, currentTrack } = get();
      const kept = queue.slice(0, queueIndex + 1);
      set({ queue: kept, originalQueue: currentTrack ? kept : [] });
    },

    clearQueue: () => {
      set({
        queue: [],
        originalQueue: [],
        queueIndex: -1,
        currentTrack: null,
        isPlaying: false,
        isLoading: false,
        currentTime: 0,
        duration: 0,
        isCued: false,
        resumeAt: null,
      });
      transport?.stop();
    },

    toggleFavorite: (trackId: string) => {
      const { library, queue, currentTrack } = get();
      const toggle = (t: Track) => (t.id === trackId ? { ...t, isFavorite: !t.isFavorite } : t);

      const updates: Partial<PlayerState> = {
        library: library.map(toggle),
        queue: queue.map(toggle),
      };
      if (currentTrack?.id === trackId) {
        updates.currentTrack = { ...currentTrack, isFavorite: !currentTrack.isFavorite };
      }
      set(updates);
    },

    incrementTrackPlayCount: (trackId: string) => {
      const { library, queue, currentTrack } = get();
      const increment = (t: Track) =>
        t.id === trackId ? { ...t, playCount: (t.playCount ?? 0) + 1 } : t;

      const updates: Partial<PlayerState> = {
        library: library.map(increment),
        queue: queue.map(increment),
      };
      if (currentTrack?.id === trackId) {
        updates.currentTrack = { ...currentTrack, playCount: (currentTrack.playCount ?? 0) + 1 };
      }
      set(updates);
    },

    toggleShuffle: () => {
      const { isShuffled, queue, queueIndex, originalQueue, currentTrack } = get();
      if (!isShuffled) {
        set({
          originalQueue: queue,
          queue: shuffledAround(queue, currentTrack),
          queueIndex: currentTrack ? 0 : -1,
          isShuffled: true,
        });
        return;
      }
      const order = unshuffledOrder(originalQueue, queue);
      set({
        queue: order.map(i => queue[i]),
        queueIndex: currentTrack ? order.indexOf(queueIndex) : -1,
        isShuffled: false,
      });
    },

    cycleRepeatMode: () => {
      const modes: RepeatMode[] = ['off', 'all', 'one'];
      const { repeatMode } = get();
      set({ repeatMode: modes[(modes.indexOf(repeatMode) + 1) % modes.length] });
    },

    restoreQueue: ({ queue, queueIndex, position, ...rest }) => {
      set(rest);
      cue(queue, queueIndex, position);
    },

    _syncPlayback: ({ isPlaying, isBuffering, currentTime, duration }) => {
      const { currentTrack, isCued, error, currentTime: held } = get();
      if (isCued) {
        // Nothing is loaded for a restored track, so the engine has nothing to
        // report. One that broke off can be started again without the app, from
        // the lock screen or a headset. Follow the engine again then, but not on
        // a report from before the error that arrives late.
        if (error === null) return;
        if (!isPlaying) stoppedSinceError = true;
        if (!isPlaying || !stoppedSinceError) return;
        const behind = brokeBeforeSpot && currentTime < held - RESUME_SLACK_SECONDS;
        if (behind) resumeSeekSent = false;
        set({ isCued: false, error: null, ...(behind && { resumeAt: held }) });
      }
      const { resumeAt } = get();
      const live = currentTrack?.isLive ?? false;
      const length = live || !isFinite(duration) ? 0 : duration;
      if (resumeAt !== null) {
        // Hold the saved position until the seek lands: reports sent before it
        // still say 0. A track that plays on without a known duration, or
        // cannot be seeked, goes back to the engine's own time.
        const seekNow = length > 0 && !resumeSeekSent;
        if (seekNow || currentTime < Math.min(RESUME_START_SECONDS, resumeAt)) {
          set({
            isPlaying,
            isLoading: isBuffering,
            currentTime: resumeAt,
            ...(length > 0 && { duration: length }),
          });
          if (seekNow) {
            resumeSeekSent = true;
            transport?.seekTo(resumeAt);
          }
          return;
        }
        set({ resumeAt: null });
      }
      set({
        isPlaying,
        isLoading: isBuffering,
        currentTime: live ? 0 : currentTime,
        duration: length,
      });
    },
    _setError: error => {
      const { currentTrack, isCued, resumeAt } = get();
      // The engine drops a track it could not go on with (a stream that lost the
      // network for long). Cueing it lets play load it again from the same spot.
      const dropped = error !== null && currentTrack !== null && !currentTrack.isLive;
      stoppedSinceError = false;
      // An error is reported more than once, and only the first still has `resumeAt`.
      if (dropped) brokeBeforeSpot = resumeAt !== null || (isCued && brokeBeforeSpot);
      set({
        error,
        isLoading: false,
        ...(dropped && { isPlaying: false, isCued: true, resumeAt: null }),
      });
    },

    _onTrackEnd: () => {
      const { repeatMode, currentTrack, stopAfterCurrent } = get();
      if (!currentTrack || currentTrack.isLive) return;
      if (stopAfterCurrent) {
        transport?.pause();
        transport?.seekTo(0);
        set({ isPlaying: false, currentTime: 0, stopAfterCurrent: false });
        return;
      }
      if (repeatMode === 'one') {
        set(s => ({ currentTime: 0, isPlaying: true, seekCount: s.seekCount + 1 }));
        transport?.seekTo(0);
        transport?.play();
        return;
      }
      advanceTo(nextIndex());
    },
  };
});
