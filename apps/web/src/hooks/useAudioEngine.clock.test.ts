import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useSleepTimerStore } from '@/stores/useSleepTimerStore';
import { useSpeedStore } from '@/stores/useSpeedStore';
import type { Track } from '@/stores/types';
import {
  creditedListeningSeconds,
  fadeIn,
  fadeOut,
  sampleRamp,
  useAudioEngine,
} from './useAudioEngine';

/**
 * The engine's clock with the window hidden to the tray: animation frames never
 * fire. Everything that has to keep happening (crossfades, the sleep fade,
 * listening time) is asserted with `requestAnimationFrame` stubbed to a no-op,
 * the decks' own media clocks advancing in (fake) real time, and the Web Audio
 * graph replaced by a recorder of the ramps scheduled on it.
 */

const graph = vi.hoisted(() => ({
  ramps: [] as Array<{ deck: 'A' | 'B'; values: number[]; duration: number }>,
  gains: [] as Array<{ deck: 'A' | 'B'; value: number }>,
  /** Every gain decision in order: a plain set, or a ramp and where it ends. */
  last: { A: null, B: null } as Record<'A' | 'B', number | null>,
  /** Every reverb amount handed to the graph, in order. */
  reverb: [] as number[],
  /** Whether the graph exists, and whether the reverb branch hangs off it. */
  built: false,
  reverbWired: false,
}));

vi.mock('@/lib/audioAnalyser', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/audioAnalyser')>()),
  initAnalyser: vi.fn(() => {
    graph.built = true;
  }),
  destroyAnalyser: vi.fn(() => {
    graph.built = false;
    graph.reverbWired = false;
  }),
  setDeckGain: vi.fn((deck: 'A' | 'B', value: number) => {
    graph.gains.push({ deck, value });
    graph.last[deck] = value;
  }),
  rampDeckGain: vi.fn((deck: 'A' | 'B', values: readonly number[], duration: number) => {
    graph.ramps.push({ deck, values: [...values], duration });
    graph.last[deck] = values.at(-1) ?? null;
    return true;
  }),
  isAnalyserReady: () => true,
  resumeAudioContext: vi.fn(),
  applyEqPreset: vi.fn(),
  setEqEnabled: vi.fn(),
  setPreampDb: vi.fn(),
  // Drops what the real one drops: anything before the graph, and a 0 with no
  // branch to silence.
  setReverbAmount: vi.fn((amount: number) => {
    if (!graph.built || (amount <= 0 && !graph.reverbWired)) return;
    graph.reverbWired = amount > 0;
    graph.reverb.push(amount);
  }),
}));

vi.mock('@/lib/bridge/stream-urls', () => ({
  toStreamUrl: (filePath: string) => `http://127.0.0.1:1/audio${filePath}`,
}));

const TRACK_SECONDS = 200;

/**
 * An `<audio>` whose clock runs while it plays, the way a real one keeps
 * playing (and keeps its `currentTime` moving) in a hidden window. The clock
 * runs at `playbackRate`, and `load` resets that to `defaultPlaybackRate` as the
 * media load algorithm does.
 */
class FakeAudio extends EventTarget {
  static decks: FakeAudio[] = [];

  src = '';
  preload = '';
  crossOrigin: string | null = null;
  volume = 1;
  duration = Number.NaN;
  readyState = 0;
  paused = true;
  ended = false;
  seeking = false;
  error = null;
  preservesPitch = true;
  defaultPlaybackRate = 1;
  private rate = 1;
  private offset = 0;
  private since = 0;

  constructor() {
    super();
    FakeAudio.decks.push(this);
  }

  get currentTime(): number {
    if (this.paused) return this.offset;
    return this.offset + ((performance.now() - this.since) / 1000) * this.rate;
  }

  set currentTime(value: number) {
    this.offset = value;
    this.since = performance.now();
  }

  get playbackRate(): number {
    return this.rate;
  }

  set playbackRate(value: number) {
    const position = this.currentTime;
    this.rate = value;
    this.currentTime = position;
  }

  load(): void {
    this.playbackRate = this.defaultPlaybackRate;
    if (!this.src) return;
    this.readyState = 4;
    this.duration = TRACK_SECONDS;
    this.currentTime = 0;
  }

  play(): Promise<void> {
    if (this.paused) {
      this.since = performance.now();
      this.paused = false;
    }
    return Promise.resolve();
  }

  pause(): void {
    if (!this.paused) {
      this.offset = this.currentTime;
      this.paused = true;
    }
  }
}

function track(id: string): Track {
  return {
    id,
    title: `Track ${id}`,
    artist: 'Yumemi',
    album: 'Lofi',
    filePath: `/music/${id}.mp3`,
    duration: TRACK_SECONDS,
    loudnessLufs: null,
    albumLoudnessLufs: null,
    truePeakDb: null,
  } as unknown as Track;
}

const initialState = usePlaybackStore.getState();
const initialSpeed = useSpeedStore.getState();

function play(tracks: Track[], extra: Partial<ReturnType<typeof usePlaybackStore.getState>> = {}) {
  usePlaybackStore.setState({
    queue: tracks,
    queueIndex: 0,
    currentTrack: tracks[0],
    isPlaying: true,
    volume: 0.8,
    isMuted: false,
    repeatMode: 'off',
    loudnessEnabled: false,
    ...extra,
  });
}

/** Let `ms` of wall time pass, ticking the clock the way the interval does. */
function elapse(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'],
  });
  FakeAudio.decks = [];
  graph.ramps = [];
  graph.gains = [];
  graph.last = { A: null, B: null };
  graph.reverb = [];
  graph.built = false;
  graph.reverbWired = false;
  vi.stubGlobal('Audio', FakeAudio);
  // A hidden window: frames are requested and never delivered.
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 1)
  );
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  usePlaybackStore.setState(initialState, true);
  useSpeedStore.setState(initialSpeed, true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  usePlaybackStore.setState(initialState, true);
  useSpeedStore.setState(initialSpeed, true);
});

describe('the playback clock with no animation frames', () => {
  it('starts a crossfade on time and completes it', () => {
    const [first, second] = [track('a'), track('b')];
    play([first, second], { crossfadeEnabled: true, crossfadeDuration: 4 });
    renderHook(() => useAudioEngine());
    const [deckA, deckB] = FakeAudio.decks;
    expect(deckA.paused).toBe(false);

    // Five seconds from the end: one second before the crossfade window.
    act(() => {
      deckA.currentTime = TRACK_SECONDS - 5;
    });
    elapse(500);
    expect(graph.ramps).toHaveLength(0);

    elapse(1000);
    const outgoing = graph.ramps.filter(ramp => ramp.deck === 'A').at(-1);
    const incoming = graph.ramps.filter(ramp => ramp.deck === 'B').at(-1);
    expect(outgoing, 'the outgoing deck is ramped down on the audio clock').toBeDefined();
    expect(incoming, 'the incoming deck is ramped up on the audio clock').toBeDefined();
    expect(outgoing!.values.at(0)).toBeCloseTo(0.8, 2);
    expect(outgoing!.values.at(-1)).toBeCloseTo(0, 5);
    expect(incoming!.values.at(0)).toBeCloseTo(0, 2);
    expect(incoming!.values.at(-1)).toBeCloseTo(0.8, 5);
    expect(outgoing!.duration).toBeGreaterThan(3.5);
    expect(outgoing!.duration).toBeLessThanOrEqual(4);
    expect(deckB.paused, 'the incoming deck plays').toBe(false);
    expect(usePlaybackStore.getState().currentTrack?.id).toBe('a');

    elapse(4500);
    const state = usePlaybackStore.getState();
    expect(state.currentTrack?.id, 'the crossfade completed and advanced').toBe('b');
    expect(state.queueIndex).toBe(1);
    expect(deckA.paused, 'the outgoing deck is stopped').toBe(true);
    expect(deckB.paused).toBe(false);
  });

  it('fades the sleep timer out to silence on the audio clock', () => {
    play([track('a')], { sleepFadeDuration: 12 });
    renderHook(() => useAudioEngine());
    elapse(1000);

    act(() => {
      usePlaybackStore.getState()._setSleepFading(true);
    });

    const fade = graph.ramps.filter(ramp => ramp.deck === 'A').at(-1);
    expect(fade, 'the fade is scheduled the moment the timer asks').toBeDefined();
    expect(fade!.values.at(0)).toBeCloseTo(0.8, 2);
    expect(fade!.values.at(-1), 'it ends in silence').toBeCloseTo(0, 5);
    expect(fade!.duration).toBeCloseTo(12, 5);
  });

  it('restores the volume when the sleep timer is cancelled mid-fade', async () => {
    play([track('a')], { sleepFadeDuration: 12 });
    renderHook(() => useAudioEngine());
    act(() => {
      usePlaybackStore.getState()._setSleepFading(true);
    });
    elapse(3000);
    graph.gains = [];

    await act(async () => {
      usePlaybackStore.getState()._setSleepFading(false);
      await Promise.resolve();
    });

    expect(graph.gains).toContainEqual({ deck: 'A', value: 0.8 });
  });

  it('counts listening time while no frames run', async () => {
    const [first, second] = [track('a'), track('b')];
    play([first, second]);
    renderHook(() => useAudioEngine());

    elapse(45_000);
    await act(async () => {
      usePlaybackStore.getState().next();
      await Promise.resolve();
    });

    const recordPlay = vi.mocked(window.electronAPI.db.history.recordPlay);
    expect(recordPlay).toHaveBeenCalled();
    const [{ playedSeconds }] = recordPlay.mock.calls.at(-1)!;
    expect(playedSeconds).toBeGreaterThan(44);
    expect(playedSeconds).toBeLessThanOrEqual(45.5);
  });

  it('keeps the store position moving for the OS surfaces and resume', () => {
    play([track('a')]);
    renderHook(() => useAudioEngine());

    elapse(10_000);

    expect(usePlaybackStore.getState().currentTime).toBeGreaterThan(9.5);
  });
});

/**
 * A sleep fade that is running when the crossfade window arrives. The crossfade
 * takes the gains over and the fade ends; whatever the user or the timer does
 * during the crossfade, the next track must end up audible. The regression
 * this pins: the fade stayed marked active through the crossfade, and the next
 * track was then "faded" from a start time long past, straight to silence.
 */
describe('a sleep fade overlapping a crossfade', () => {
  function crossfadeDuringSleepFade(sleepFadeDuration: number) {
    play([track('a'), track('b')], {
      crossfadeEnabled: true,
      crossfadeDuration: 4,
      sleepFadeDuration,
    });
    renderHook(() => useAudioEngine());
    const [deckA] = FakeAudio.decks;
    act(() => {
      deckA.currentTime = TRACK_SECONDS - 8;
    });
    elapse(500);
    act(() => {
      usePlaybackStore.getState()._setSleepFading(true);
    });
    // Into the crossfade window: the crossfade starts while the fade runs.
    elapse(4000);
    expect(graph.ramps.some(ramp => ramp.deck === 'B')).toBe(true);
  }

  /** The gain the deck is left at: a plain set, or where its last ramp ends. */
  function settledGain(deck: 'A' | 'B'): number | null {
    return graph.last[deck];
  }

  it('(d) cancelling the sleep timer mid-crossfade leaves the next track audible', async () => {
    crossfadeDuringSleepFade(12);

    await act(async () => {
      usePlaybackStore.getState()._setSleepFading(false);
      await Promise.resolve();
    });
    elapse(5000);

    expect(usePlaybackStore.getState().currentTrack?.id).toBe('b');
    expect(usePlaybackStore.getState().isPlaying).toBe(true);
    expect(settledGain('B')).toBeCloseTo(0.8, 2);
  });

  it('(b) the timer pausing mid-crossfade, then a later play, is audible', async () => {
    crossfadeDuringSleepFade(8);

    await act(async () => {
      // Exactly what the sleep timer's fade timeout does.
      const s = usePlaybackStore.getState();
      s._setSleepFading(false);
      s.pause();
      await Promise.resolve();
    });
    elapse(60_000);
    await act(async () => {
      usePlaybackStore.getState().play();
      await Promise.resolve();
    });
    elapse(1000);

    expect(usePlaybackStore.getState().currentTrack?.id).toBe('b');
    expect(usePlaybackStore.getState().isPlaying).toBe(true);
    expect(settledGain('B')).toBeCloseTo(0.8, 2);
  });

  /**
   * Nobody intervenes: the timer is still fading when the crossfade completes.
   * The crossfade ended the old fade, so the next track gets a fresh one from
   * the user's volume, the old frame loop's behaviour, rather than inheriting
   * a fade whose start time lies in the previous track.
   */
  it('(e) a fade still running after the crossfade starts afresh on the next track', () => {
    crossfadeDuringSleepFade(30);

    elapse(5000);

    expect(usePlaybackStore.getState().currentTrack?.id).toBe('b');
    const onB = graph.ramps.filter(ramp => ramp.deck === 'B');
    // The fresh fade: the full length, from the user's volume. (Later ramps
    // on B are the same fade rescheduled from its progress.)
    const fresh = onB.find(ramp => ramp.duration > 29);
    expect(fresh, 'a full-length fade starts on the next track').toBeDefined();
    expect(fresh!.values.at(0)).toBeCloseTo(0.8, 2);
    expect(onB.at(-1)!.values.at(-1), 'it still ends in silence').toBeCloseTo(0, 5);
  });

  it('(c) a manual pause and resume during that crossfade is audible', async () => {
    crossfadeDuringSleepFade(12);

    await act(async () => {
      usePlaybackStore.getState().pause();
      await Promise.resolve();
    });
    elapse(30_000);
    await act(async () => {
      usePlaybackStore.getState().play();
      await Promise.resolve();
    });
    elapse(1000);

    expect(usePlaybackStore.getState().currentTrack?.id).toBe('b');
    expect(usePlaybackStore.getState().isPlaying).toBe(true);
    expect(settledGain('B')).toBeCloseTo(0.8, 2);
  });
});

describe('two seeks in quick succession', () => {
  /**
   * A seek holds the store position for 300 ms so a stale media clock cannot
   * pull the seek bar back. The regression this pins: the first seek's timer
   * still ran after a second seek and released the hold early.
   */
  it('holds the position for the full window after the second seek', () => {
    play([track('a')]);
    renderHook(() => useAudioEngine());
    // The clock ticks every 250 ms; start between two ticks.
    elapse(1020);

    act(() => {
      usePlaybackStore.getState().seek(50);
    });
    elapse(230);
    act(() => {
      usePlaybackStore.getState().seek(100);
    });
    // Past the first seek's 300 ms and through the next tick, still inside
    // the second seek's window.
    elapse(260);

    expect(usePlaybackStore.getState().currentTime).toBe(100);
  });
});

describe('a crossfade that starts late', () => {
  /**
   * The clock ticks every 250 ms, so the crossfade can start after its window
   * opened. The ramp must still end by the time the outgoing track does.
   */
  it('ramps over what is left of the outgoing track, not the full length', () => {
    play([track('a'), track('b')], { crossfadeEnabled: true, crossfadeDuration: 4 });
    renderHook(() => useAudioEngine());
    const [deckA] = FakeAudio.decks;

    // Already inside the window when the clock first looks: 3 s left.
    act(() => {
      deckA.currentTime = TRACK_SECONDS - 3;
    });
    elapse(250);

    const outgoing = graph.ramps.filter(ramp => ramp.deck === 'A').at(-1);
    expect(outgoing).toBeDefined();
    expect(outgoing!.duration).toBeLessThanOrEqual(3);
    expect(outgoing!.duration).toBeGreaterThan(2.5);
    expect(outgoing!.values.at(-1)).toBeCloseTo(0, 5);
  });
});

describe('playback speed', () => {
  const TRACKS = [track('a'), track('b'), track('c')];

  function setSpeed(speed: number) {
    act(() => {
      useSpeedStore.getState().setSpeed(speed);
    });
  }

  function lastRamp(deck: 'A' | 'B') {
    return graph.ramps.filter(ramp => ramp.deck === deck).at(-1);
  }

  /** Put the active deck `realSeconds` before its end at `speed`. */
  function jumpBeforeEnd(deck: FakeAudio, realSeconds: number, speed: number) {
    act(() => {
      deck.currentTime = TRACK_SECONDS - realSeconds * speed;
    });
  }

  function expectDeckSpeed(deck: FakeAudio, speed: number) {
    expect(deck.playbackRate).toBe(speed);
    expect(deck.defaultPlaybackRate, 'the next load must not reset it').toBe(speed);
    expect(deck.preservesPitch, 'pitch follows the speed').toBe(false);
  }

  it('starts a remembered speed from the first load', () => {
    useSpeedStore.setState({ speed: 0.85 });
    play(TRACKS);
    renderHook(() => useAudioEngine());

    expectDeckSpeed(FakeAudio.decks[0], 0.85);
  });

  it('keeps the speed across a skip to a track that was not buffered', () => {
    play(TRACKS);
    renderHook(() => useAudioEngine());
    setSpeed(1.2);
    act(() => {
      usePlaybackStore.setState({ currentTrack: TRACKS[2], queueIndex: 2 });
    });

    expect(FakeAudio.decks[0].src).toContain('/music/c.mp3');
    expectDeckSpeed(FakeAudio.decks[0], 1.2);
  });

  it('pre-buffers the next deck at the right speed, and moves it with the setting', () => {
    useSpeedStore.setState({ speed: 1.3 });
    play(TRACKS, { crossfadeEnabled: false });
    renderHook(() => useAudioEngine());
    const [deckA, deckB] = FakeAudio.decks;

    // 35 s of song is 27 s of listening at 1.3x: inside the 30 s window.
    act(() => {
      deckA.currentTime = TRACK_SECONDS - 35;
    });
    elapse(250);
    expect(deckB.src).toContain('/music/b.mp3');
    expectDeckSpeed(deckB, 1.3);

    setSpeed(0.7);
    expectDeckSpeed(deckB, 0.7);

    act(() => {
      usePlaybackStore.getState().next();
    });
    expect(deckB.paused).toBe(false);
    expectDeckSpeed(deckB, 0.7);
  });

  it('waits longer to pre-buffer when slowed, measured in real seconds', () => {
    useSpeedStore.setState({ speed: 0.7 });
    play(TRACKS, { crossfadeEnabled: false });
    renderHook(() => useAudioEngine());
    const [deckA, deckB] = FakeAudio.decks;

    // 28 s of song is still 40 s of listening.
    act(() => {
      deckA.currentTime = TRACK_SECONDS - 28;
    });
    elapse(250);
    expect(deckB.src).toBe('');

    elapse(10_000);
    expect(deckB.src).toContain('/music/b.mp3');
  });

  it.each([0.7, 1.3])('starts and finishes a crossfade in real seconds at %s', speed => {
    useSpeedStore.setState({ speed });
    play(TRACKS, { crossfadeEnabled: true, crossfadeDuration: 4 });
    renderHook(() => useAudioEngine());
    const [deckA, deckB] = FakeAudio.decks;

    jumpBeforeEnd(deckA, 5, speed);
    elapse(500);
    expect(graph.ramps, 'not yet: more than four real seconds left').toHaveLength(0);

    elapse(1000);
    const outgoing = lastRamp('A');
    expect(outgoing!.duration).toBeGreaterThan(3.5);
    expect(outgoing!.duration).toBeLessThanOrEqual(4);
    expectDeckSpeed(deckB, speed);
    expect(deckB.paused).toBe(false);

    elapse(4000);
    expect(usePlaybackStore.getState().currentTrack?.id).toBe('b');
  });

  it('shortens a running crossfade when a speed-up would cut the outgoing track off', () => {
    useSpeedStore.setState({ speed: 0.7 });
    play(TRACKS, { crossfadeEnabled: true, crossfadeDuration: 4 });
    renderHook(() => useAudioEngine());
    const [deckA, deckB] = FakeAudio.decks;
    jumpBeforeEnd(deckA, 4, 0.7);
    elapse(1000);
    expect(lastRamp('A')).toBeDefined();
    const before = graph.ramps.length;

    setSpeed(1.3);

    expectDeckSpeed(deckA, 1.3);
    expectDeckSpeed(deckB, 1.3);
    const left = (TRACK_SECONDS - deckA.currentTime) / 1.3;
    const [outgoing, incoming] = graph.ramps.slice(before);
    expect(outgoing.duration).toBeCloseTo(left, 2);
    expect(incoming.duration).toBeCloseTo(left, 2);
    // Equal power at the join: the gains go on from where they were.
    const power = outgoing.values[0] ** 2 + incoming.values[0] ** 2;
    expect(Math.sqrt(power)).toBeCloseTo(0.8, 5);
    expect(outgoing.values[0], 'part way through, not restarted').toBeLessThan(0.8);

    elapse(left * 1000 + 250);
    expect(usePlaybackStore.getState().currentTrack?.id).toBe('b');
    expect(graph.last.B).toBeCloseTo(0.8, 5);
  });

  it('leaves the ramps of a running crossfade alone when slowing down', () => {
    play(TRACKS, { crossfadeEnabled: true, crossfadeDuration: 4 });
    renderHook(() => useAudioEngine());
    const [deckA] = FakeAudio.decks;
    jumpBeforeEnd(deckA, 4, 1);
    elapse(1000);
    const before = graph.ramps.length;

    setSpeed(0.7);

    expect(graph.ramps).toHaveLength(before);
    elapse(4000);
    expect(usePlaybackStore.getState().currentTrack?.id).toBe('b');
  });

  it('does not disturb a running sleep fade', () => {
    play([track('a')], { sleepFadeDuration: 12 });
    renderHook(() => useAudioEngine());
    act(() => {
      usePlaybackStore.getState()._setSleepFading(true);
    });
    elapse(3000);
    const { ramps, gains } = { ramps: graph.ramps.length, gains: graph.gains.length };

    setSpeed(0.7);
    elapse(1000);

    expect(graph.ramps).toHaveLength(ramps);
    expect(graph.gains).toHaveLength(gains);
    expect(graph.last.A, 'still on its way to silence').toBeCloseTo(0, 5);
  });

  it('stops at the end of the track when the sleep timer asks, at any speed', async () => {
    useSpeedStore.setState({ speed: 0.7 });
    play(TRACKS, { crossfadeEnabled: true, crossfadeDuration: 4 });
    renderHook(() => useAudioEngine());
    const [deckA, deckB] = FakeAudio.decks;
    act(() => {
      useSleepTimerStore.getState().startStopAfter('track');
    });
    jumpBeforeEnd(deckA, 3, 0.7);
    elapse(2500);
    expect(deckB.src, 'no early crossfade').toBe('');

    await act(async () => {
      deckA.dispatchEvent(new Event('ended'));
      await Promise.resolve();
    });
    expect(usePlaybackStore.getState().isPlaying).toBe(false);
    expect(usePlaybackStore.getState().currentTrack?.id).toBe('a');
  });

  it('keeps the position in song time and hands over a fresh one on a change', () => {
    play([track('a')]);
    renderHook(() => useAudioEngine());
    elapse(1000);
    setSpeed(1.3);
    // Between two ticks, so only the change itself can have written it.
    elapse(10_100);
    setSpeed(0.7);

    expect(usePlaybackStore.getState().currentTime).toBeCloseTo(1 + 10.1 * 1.3, 5);
  });

  it('hands over a fresh position when the change comes while paused', () => {
    play([track('a')]);
    renderHook(() => useAudioEngine());
    elapse(1100);
    act(() => {
      usePlaybackStore.setState({ isPlaying: false, currentTime: 0 });
    });
    setSpeed(0.7);

    expect(usePlaybackStore.getState().currentTime).toBeCloseTo(1.1, 5);
  });

  it('hands over a fresh position right after a seek, but not during one', () => {
    play([track('a')]);
    renderHook(() => useAudioEngine());
    const [deckA] = FakeAudio.decks;
    elapse(1000);
    act(() => {
      usePlaybackStore.getState().seek(50);
    });
    act(() => {
      usePlaybackStore.setState({ currentTime: 1 });
    });
    deckA.seeking = true;
    setSpeed(0.7);
    expect(usePlaybackStore.getState().currentTime).toBe(1);

    deckA.seeking = false;
    setSpeed(1.3);
    expect(usePlaybackStore.getState().currentTime).toBeCloseTo(50, 5);
  });

  it.each([0.7, 1.3])('reports the real time a play took at %s', async speed => {
    useSpeedStore.setState({ speed });
    play(TRACKS);
    renderHook(() => useAudioEngine());
    elapse(60_000);
    // Half a minute away from the player is not listening.
    act(() => {
      usePlaybackStore.setState({ isPlaying: false });
    });
    elapse(30_000);
    await playedSeconds();

    const recordPlay = vi.mocked(window.electronAPI.db.history.recordPlay);
    const { realSeconds } = recordPlay.mock.calls.at(-1)![0];
    expect(realSeconds).toBeGreaterThan(59);
    expect(realSeconds).toBeLessThanOrEqual(60.5);
  });

  async function playedSeconds(): Promise<number> {
    await act(async () => {
      usePlaybackStore.getState().next();
      await Promise.resolve();
    });
    const recordPlay = vi.mocked(window.electronAPI.db.history.recordPlay);
    return recordPlay.mock.calls.at(-1)![0].playedSeconds;
  }

  it.each([0.7, 1.3])('credits listening in song seconds at %s', async speed => {
    useSpeedStore.setState({ speed });
    play(TRACKS);
    renderHook(() => useAudioEngine());
    elapse(60_000);

    const played = await playedSeconds();
    expect(played).toBeGreaterThan(59 * speed);
    expect(played).toBeLessThanOrEqual(60.5 * speed);
  });

  it('credits each stretch at the speed it was heard at', async () => {
    useSpeedStore.setState({ speed: 1.3 });
    play(TRACKS);
    renderHook(() => useAudioEngine());
    elapse(30_100);
    setSpeed(0.7);
    elapse(30_000);

    const played = await playedSeconds();
    expect(played).toBeGreaterThan(30.1 * 1.3 + 30 * 0.7 - 0.5);
    expect(played).toBeLessThanOrEqual(30.1 * 1.3 + 30 * 0.7 + 0.01);
  });

  it('does not count a seek as listening at a high speed', async () => {
    useSpeedStore.setState({ speed: 1.3 });
    play(TRACKS);
    renderHook(() => useAudioEngine());
    elapse(40_000);
    act(() => {
      usePlaybackStore.getState().seek(150);
    });
    elapse(2000);

    expect(await playedSeconds()).toBeLessThanOrEqual(42 * 1.3 + 0.5);
  });

  describe('streams', () => {
    // Search previews play through the same proxy address as radio.
    const preview = { ...track('p'), filePath: 'shiranami-radio://preview' } as Track;

    it('plays them at normal speed with no reverb, then returns to the setting', () => {
      useSpeedStore.setState({ speed: 0.85, reverb: 0.5 });
      play([track('a'), preview, track('c')]);
      renderHook(() => useAudioEngine());
      const [deckA] = FakeAudio.decks;
      expect(graph.reverb.at(-1)).toBe(0.5);

      act(() => {
        usePlaybackStore.setState({ currentTrack: preview, queueIndex: 1 });
      });
      expect(deckA.playbackRate).toBe(1);
      expect(deckA.defaultPlaybackRate).toBe(1);
      expect(graph.reverb.at(-1)).toBe(0);

      act(() => {
        useSpeedStore.setState({ speed: 1.2, reverb: 0.7 });
      });
      expect(deckA.playbackRate, 'a change while streaming waits').toBe(1);
      expect(graph.reverb.at(-1)).toBe(0);

      act(() => {
        usePlaybackStore.setState({ currentTrack: track('c'), queueIndex: 2 });
      });
      expectDeckSpeed(deckA, 1.2);
      expect(graph.reverb.at(-1)).toBe(0.7);
    });
  });

  it('brings a remembered reverb in on the first play after a restart', () => {
    useSpeedStore.setState({ reverb: 0.5 });
    play(TRACKS, { isPlaying: false });
    renderHook(() => useAudioEngine());
    expect(graph.reverb, 'no graph yet, so nothing can have taken it').toEqual([]);

    act(() => {
      usePlaybackStore.setState({ isPlaying: true });
    });
    expect(graph.reverb).toEqual([0.5]);
  });

  describe('the reverb tail', () => {
    beforeEach(() => {
      useSpeedStore.setState({ reverb: 0.5 });
      play(TRACKS);
      renderHook(() => useAudioEngine());
      elapse(1000);
    });

    it.each([
      ['pause', { isPlaying: false }],
      ['mute', { isMuted: true }],
      ['volume zero', { volume: 0 }],
    ])('is silenced by %s and comes back after it', (_, change) => {
      const { isPlaying, isMuted, volume } = usePlaybackStore.getState();
      act(() => {
        usePlaybackStore.setState(change);
      });
      expect(graph.reverb.at(-1)).toBe(0);

      act(() => {
        usePlaybackStore.setState({ isPlaying, isMuted, volume });
      });
      expect(graph.reverb.at(-1)).toBe(0.5);
    });

    it('rings over a seek and a track change', () => {
      const before = graph.reverb.length;
      act(() => {
        usePlaybackStore.getState().seek(50);
      });
      act(() => {
        usePlaybackStore.getState().next();
      });
      expect(graph.reverb).toHaveLength(before);
    });
  });
});

describe('sampleRamp', () => {
  it('samples the rest of a curve, scaled, ending on its final value', () => {
    const values = sampleRamp(fadeOut, 0.5, 0.8, 2);
    expect(values.at(0)).toBeCloseTo(0.8 * fadeOut(0.5), 6);
    expect(values.at(-1)).toBeCloseTo(0, 6);
    expect(values.length).toBeGreaterThanOrEqual(61);
  });

  it('never produces fewer than two points', () => {
    expect(sampleRamp(fadeIn, 0.999, 1, 0.001)).toHaveLength(2);
  });
});

describe('creditedListeningSeconds', () => {
  it('credits the media time played between two sparse ticks', () => {
    // A hidden window may tick once a minute; a minute of audio is a minute.
    expect(creditedListeningSeconds(60, 60)).toBe(60);
  });

  it('never credits more than the wall clock allows', () => {
    // A seek forward moves the media clock without time passing.
    expect(creditedListeningSeconds(90, 1)).toBeCloseTo(1.25, 6);
  });

  it('allows for how fast the song runs', () => {
    expect(creditedListeningSeconds(13, 10, 1.3)).toBe(13);
    expect(creditedListeningSeconds(90, 1, 0.7)).toBeCloseTo(0.95, 6);
  });

  it('credits nothing when the media clock did not move forward', () => {
    expect(creditedListeningSeconds(0, 5)).toBe(0);
    expect(creditedListeningSeconds(-30, 5)).toBe(0);
    expect(creditedListeningSeconds(Number.NaN, 5)).toBe(0);
  });
});
