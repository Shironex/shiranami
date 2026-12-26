import type { AudioStatus } from 'expo-audio';
import { usePlayerStore, type Track } from '@/stores/usePlayerStore';
import {
  startPlaybackService,
  stopPlaybackService,
  type LockScreenSkip,
} from '@/lib/playback-service';

type StatusListener = (status: AudioStatus) => void;
type SkipListener = (event: LockScreenSkip) => void;
type Subscription = { remove: () => void };

const mockPlayer = {
  listener: null as StatusListener | null,
  skipListener: null as SkipListener | null,
  skipRemove: jest.fn(),
  volume: 1,
  replace: jest.fn(),
  play: jest.fn(),
  pause: jest.fn(),
  seekTo: jest.fn(() => Promise.resolve()),
  remove: jest.fn(),
  setActiveForLockScreen: jest.fn(),
  updateLockScreenMetadata: jest.fn(),
  addListener: jest.fn((event: string, listener: StatusListener | SkipListener): Subscription => {
    if (event === 'lockScreenSkip') {
      mockPlayer.skipListener = listener as SkipListener;
      return { remove: mockPlayer.skipRemove };
    }
    mockPlayer.listener = listener as StatusListener;
    return { remove: jest.fn() };
  }),
};

jest.mock('expo-audio', () => ({
  createAudioPlayer: jest.fn(() => mockPlayer),
  setAudioModeAsync: jest.fn(() => Promise.resolve()),
  requestNotificationPermissionsAsync: jest.fn(() => Promise.resolve({ granted: true })),
}));

const mockNoisy = { listener: null as (() => void) | null, remove: jest.fn() };

jest.mock('@/modules/audio-noisy', () => ({
  addBecomingNoisyListener: jest.fn((listener: () => void) => {
    mockNoisy.listener = listener;
    return mockNoisy.remove;
  }),
}));

const { createAudioPlayer, setAudioModeAsync } = jest.requireMock('expo-audio');

const initialState = usePlayerStore.getState();
const store = () => usePlayerStore.getState();

function track(id: string, extra: Partial<Track> = {}): Track {
  return {
    id,
    title: id,
    artist: 'Artist',
    album: 'Album',
    duration: 200,
    filePath: `file:///${id}.mp3`,
    ...extra,
  };
}

function status(extra: Partial<AudioStatus> = {}): AudioStatus {
  return {
    id: 'player',
    currentTime: 0,
    playbackState: 'ready',
    timeControlStatus: 'playing',
    reasonForWaitingToPlay: '',
    mute: false,
    duration: 200,
    playing: true,
    loop: false,
    didJustFinish: false,
    isBuffering: false,
    isLoaded: true,
    playbackRate: 1,
    shouldCorrectPitch: true,
    isLive: false,
    error: null,
    ...extra,
  } as AudioStatus;
}

const emit = (extra: Partial<AudioStatus> = {}) => mockPlayer.listener?.(status(extra));
const skip = (direction: LockScreenSkip['direction']) => mockPlayer.skipListener?.({ direction });

beforeEach(() => {
  jest.clearAllMocks();
  mockPlayer.listener = null;
  mockPlayer.skipListener = null;
  mockPlayer.volume = 1;
  usePlayerStore.setState(initialState, true);
  startPlaybackService();
});

afterEach(() => stopPlaybackService());

describe('playback service', () => {
  it('creates one player and sets a background, focus taking audio mode', () => {
    startPlaybackService();
    expect(createAudioPlayer).toHaveBeenCalledTimes(1);
    expect(setAudioModeAsync).toHaveBeenCalledWith(
      expect.objectContaining({ shouldPlayInBackground: true, interruptionMode: 'doNotMix' })
    );
  });

  it('starts the player at the store volume, not its own default', () => {
    expect(mockPlayer.volume).toBe(store().volume);
  });

  it('loads and plays the track the store picks', () => {
    const a = track('a');
    store().playFromList([a], 0);
    expect(mockPlayer.replace).toHaveBeenCalledWith(expect.objectContaining({ uri: a.filePath }));
    expect(mockPlayer.play).toHaveBeenCalled();
  });

  it('forwards pause and seek to the player', () => {
    store().playFromList([track('a')], 0);
    store().pause();
    store().seek(42);
    expect(mockPlayer.pause).toHaveBeenCalled();
    expect(mockPlayer.seekTo).toHaveBeenCalledWith(42);
  });

  it('mirrors position, duration, playing and buffering into the store', () => {
    store().playFromList([track('a')], 0);
    emit({ currentTime: 12.5, duration: 201, playing: false, isBuffering: true });

    expect(store().currentTime).toBe(12.5);
    expect(store().duration).toBe(201);
    expect(store().isPlaying).toBe(false);
    expect(store().isLoading).toBe(true);
  });

  it('advances to the next track when one ends', () => {
    const [a, b] = [track('a'), track('b')];
    store().playFromList([a, b], 0);
    emit({ didJustFinish: true, playing: false });

    expect(store().currentTrack?.id).toBe('b');
    expect(mockPlayer.replace).toHaveBeenLastCalledWith(
      expect.objectContaining({ uri: b.filePath })
    );
  });

  it('reports no position or duration for a live stream', () => {
    store().playFromList([track('radio', { isLive: true, duration: 0 })], 0);
    emit({ currentTime: 300, duration: 0, isLive: true });

    expect(store().currentTime).toBe(0);
    expect(store().duration).toBe(0);
  });

  it('stores the player error', () => {
    store().playFromList([track('a')], 0);
    emit({ error: 'Source error', playing: false });
    expect(store().error).toBe('Source error');
  });

  it('loads a track that broke off again on play, from the same spot', () => {
    store().playFromList([track('a')], 0);
    emit({ currentTime: 90 });
    emit({ currentTime: 90, error: 'Source error', playing: false });
    expect(store()).toMatchObject({ isPlaying: false, isCued: true, currentTime: 90 });

    mockPlayer.replace.mockClear();
    store().play();
    emit({ currentTime: 0, duration: 200 });
    expect(mockPlayer.replace).toHaveBeenCalledTimes(1);
    expect(mockPlayer.seekTo).toHaveBeenLastCalledWith(90);
    expect(store().error).toBeNull();
  });

  describe('after a track broke off', () => {
    // What the engine sends for a lost stream: the error, then that it is idle.
    const breakOff = () => {
      store().playFromList([track('a'), track('b')], 0);
      emit({ currentTime: 90 });
      emit({ currentTime: 90, error: 'Source error', playing: false, isLoaded: false });
      emit({ currentTime: 90, playing: false, isLoaded: false });
    };

    it('follows the engine again when play comes from the lock screen', () => {
      breakOff();
      mockPlayer.replace.mockClear();
      emit({ currentTime: 90, isBuffering: true });
      expect(store()).toMatchObject({ isPlaying: true, isLoading: true, isCued: false });
      emit({ currentTime: 95 });
      expect(store()).toMatchObject({ isPlaying: true, currentTime: 95, error: null });

      store().togglePlay();
      expect(mockPlayer.pause).toHaveBeenCalled();
      store().togglePlay();
      expect(mockPlayer.replace).not.toHaveBeenCalled();
    });

    it('does not take a late report from before the error for a new start', () => {
      store().playFromList([track('a')], 0);
      emit({ currentTime: 90 });
      emit({ currentTime: 90, error: 'Source error', playing: false });
      emit({ currentTime: 90, playing: true });
      expect(store()).toMatchObject({ isPlaying: false, isCued: true, error: 'Source error' });

      emit({ currentTime: 90, playing: false });
      emit({ currentTime: 90, playing: true });
      expect(store()).toMatchObject({ isPlaying: true, isCued: false, error: null });
    });

    it('shows the error again when the network is still gone', () => {
      breakOff();
      emit({ currentTime: 90, isBuffering: true });
      emit({ currentTime: 90, error: 'Source error', playing: false, isLoaded: false });
      expect(store()).toMatchObject({ isPlaying: false, isCued: true, error: 'Source error' });
      expect(store().currentTime).toBe(90);
    });

    describe('and a retry in the app failed before it loaded', () => {
      const failed = { currentTime: 0, duration: 0, playing: false, isLoaded: false };

      const retryAndFail = () => {
        breakOff();
        store().play();
        emit({ ...failed, error: 'Source error' });
        emit({ ...failed, error: 'Source error' });
        emit(failed);
        mockPlayer.seekTo.mockClear();
      };

      it('keeps the spot when play then comes from the lock screen', () => {
        retryAndFail();
        emit({ currentTime: 1 });
        expect(store().currentTime).toBe(90);
        expect(mockPlayer.seekTo).toHaveBeenCalledWith(90);
      });

      it('does not seek when the engine goes on at about that spot', () => {
        retryAndFail();
        emit({ currentTime: 89 });
        expect(store().currentTime).toBe(89);
        expect(mockPlayer.seekTo).not.toHaveBeenCalled();
      });

      it('goes to the spot of a seek back made while it was broken', () => {
        retryAndFail();
        store().seek(20);
        mockPlayer.seekTo.mockClear();
        emit({ currentTime: 1 });
        expect(store().currentTime).toBe(20);
        expect(mockPlayer.seekTo).toHaveBeenCalledWith(20);
      });
    });

    it('follows a seek back on the lock screen for a track that had loaded', () => {
      breakOff();
      mockPlayer.seekTo.mockClear();
      emit({ currentTime: 30, playing: false });
      emit({ currentTime: 30 });
      expect(store().currentTime).toBe(30);
      expect(mockPlayer.seekTo).not.toHaveBeenCalled();
    });

    it('takes it off the lock screen when it leaves the queue', () => {
      breakOff();
      store().removeFromQueue(0);
      expect(store()).toMatchObject({ isPlaying: false, isCued: true, error: null });
      expect(store().currentTrack?.id).toBe('b');
      expect(mockPlayer.setActiveForLockScreen).toHaveBeenLastCalledWith(false);
    });
  });

  it('ignores reports while a restored queue waits for its first play', () => {
    const [a, b] = [track('a'), track('b')];
    store().restoreQueue({
      ...{ queue: [a, b], originalQueue: [a, b], queueIndex: 1, queueSource: 'Library' },
      ...{ isShuffled: false, repeatMode: 'off', position: 42 },
    });
    emit({ currentTime: 0, playing: false });
    emit({ currentTime: 3, playing: true });
    expect(store()).toMatchObject({ isPlaying: false, isCued: true, currentTime: 42 });
  });

  it('shows the track on the lock screen without seek buttons, leaving room for next and previous', () => {
    store().playFromList([track('a', { albumArt: 'https://art/a.jpg' })], 0);
    expect(mockPlayer.setActiveForLockScreen).toHaveBeenLastCalledWith(
      true,
      { title: 'a', artist: 'Artist', albumTitle: 'Album', artworkUrl: 'https://art/a.jpg' },
      { isLiveStream: false, showSeekForward: false, showSeekBackward: false }
    );
  });

  it('keeps one media session across tracks, so Android keeps the service in the foreground', () => {
    store().playFromList([track('a'), track('b'), track('c')], 0);
    emit({ didJustFinish: true, playing: false });
    skip('next');

    expect(store().currentTrack?.id).toBe('c');
    expect(mockPlayer.setActiveForLockScreen).toHaveBeenCalledTimes(1);
    expect(mockPlayer.updateLockScreenMetadata).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: 'c' })
    );
  });

  it('rebuilds the media session when switching between library tracks and radio', () => {
    store().playFromList([track('a')], 0);
    store().playFromList([track('radio', { isLive: true, duration: 0 })], 0);
    store().playFromList([track('a')], 0);
    expect(mockPlayer.setActiveForLockScreen).toHaveBeenCalledTimes(3);
  });

  it('activates the lock screen again after the queue was cleared', () => {
    store().playFromList([track('a')], 0);
    store().clearQueue();
    store().playFromList([track('b')], 0);
    expect(mockPlayer.setActiveForLockScreen).toHaveBeenLastCalledWith(
      true,
      expect.objectContaining({ title: 'b' }),
      expect.anything()
    );
  });

  it('tries the media session again on the next track when activating it threw', () => {
    mockPlayer.setActiveForLockScreen.mockImplementationOnce(() => {
      throw new Error('service not allowed');
    });
    expect(() => store().playFromList([track('a'), track('b')], 0)).toThrow();
    store().playIndex(1);
    expect(mockPlayer.setActiveForLockScreen).toHaveBeenCalledTimes(2);
  });

  it('marks radio as live on the lock screen and hides seeking', () => {
    store().playFromList([track('radio', { isLive: true, duration: 0 })], 0);
    expect(mockPlayer.setActiveForLockScreen).toHaveBeenLastCalledWith(true, expect.anything(), {
      isLiveStream: true,
      showSeekForward: false,
      showSeekBackward: false,
    });
  });

  it('moves to the next track for a lock screen or headset next', () => {
    const [a, b] = [track('a'), track('b')];
    store().playFromList([a, b], 0);
    skip('next');

    expect(store().currentTrack?.id).toBe('b');
    expect(mockPlayer.replace).toHaveBeenLastCalledWith(
      expect.objectContaining({ uri: b.filePath })
    );
  });

  it('goes back a track for previous near the start of a track', () => {
    const [a, b] = [track('a'), track('b')];
    store().playFromList([a, b], 1);
    emit({ currentTime: 1 });
    skip('previous');
    expect(store().currentTrack?.id).toBe('a');
  });

  it('restarts the track for previous once it has played a while', () => {
    const [a, b] = [track('a'), track('b')];
    store().playFromList([a, b], 1);
    emit({ currentTime: 60 });
    skip('previous');

    expect(store().currentTrack?.id).toBe('b');
    expect(mockPlayer.seekTo).toHaveBeenLastCalledWith(0);
  });

  it('ignores next and previous during live radio', () => {
    const radio = track('radio', { isLive: true, duration: 0 });
    store().playFromList([radio, track('other-station', { isLive: true })], 0);
    mockPlayer.replace.mockClear();
    skip('next');
    skip('previous');

    expect(store().currentTrack?.id).toBe('radio');
    expect(mockPlayer.replace).not.toHaveBeenCalled();
    expect(mockPlayer.seekTo).not.toHaveBeenCalled();
  });

  it('syncs a pause from the lock screen back into the store', () => {
    store().playFromList([track('a')], 0);
    emit({ playing: false, currentTime: 30 });
    expect(store().isPlaying).toBe(false);
  });

  it('clears the lock screen when the queue is cleared', () => {
    store().playFromList([track('a')], 0);
    store().clearQueue();
    expect(mockPlayer.setActiveForLockScreen).toHaveBeenLastCalledWith(false);
  });

  it('pauses when headphones are unplugged', () => {
    store().playFromList([track('a')], 0);
    mockNoisy.listener?.();
    expect(store().isPlaying).toBe(false);
    expect(mockPlayer.pause).toHaveBeenCalled();
  });

  it('releases the player and stops driving it once stopped', () => {
    stopPlaybackService();
    expect(mockPlayer.remove).toHaveBeenCalled();
    expect(mockNoisy.remove).toHaveBeenCalled();
    expect(mockPlayer.skipRemove).toHaveBeenCalled();
    store().playFromList([track('a')], 0);
    expect(mockPlayer.replace).not.toHaveBeenCalled();
  });
});
