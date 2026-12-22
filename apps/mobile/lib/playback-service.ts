import { Platform } from 'react-native';
import {
  createAudioPlayer,
  requestNotificationPermissionsAsync,
  setAudioModeAsync,
  type AudioMetadata,
  type AudioPlayer,
  type AudioStatus,
} from 'expo-audio';
import { addBecomingNoisyListener } from '@/modules/audio-noisy';
import { attachTransport, usePlayerStore, type Track } from '@/stores/usePlayerStore';
import { isSleepTimerActive, useSleepTimerStore } from '@/stores/useSleepTimerStore';

/** How often the player reports position, in milliseconds. */
const STATUS_INTERVAL_MS = 500;

let player: AudioPlayer | null = null;
let teardown: (() => void) | null = null;

/** Mirrors one status report from the player into the store. */
export function applyStatus(status: AudioStatus): void {
  const store = usePlayerStore.getState();
  store._syncPlayback({
    isPlaying: status.playing,
    isBuffering: status.isBuffering || (!status.isLoaded && status.playing),
    currentTime: status.currentTime,
    duration: status.isLive ? 0 : status.duration,
  });
  if (status.error) store._setError(status.error);
  if (status.didJustFinish) store._onTrackEnd();
  // Status updates keep arriving while the app is in the background (the
  // media session keeps the player alive), so the sleep timer is checked
  // against the clock here too, not only on its own JS interval.
  const sleep = useSleepTimerStore.getState();
  if (isSleepTimerActive(sleep)) sleep.check();
}

function trackSource(track: Track) {
  return { uri: track.filePath, name: track.title };
}

export function lockScreenMetadata(track: Track): AudioMetadata {
  return {
    title: track.title,
    artist: track.artist,
    albumTitle: track.album || undefined,
    artworkUrl: track.albumArt || undefined,
  };
}

let notificationsRequested = false;

/** Which controls the active media session was built with; null when there is no session. */
let lockScreenLive: boolean | null = null;

/** Android 13+ hides the media notification until the user allows notifications. */
export function requestNotificationsOnce(): void {
  if (notificationsRequested || Platform.OS !== 'android') return;
  notificationsRequested = true;
  requestNotificationPermissionsAsync().catch(() => undefined);
}

/**
 * Shows the track on the lock screen and in the media notification. On Android
 * this also starts the foreground service that keeps playback alive past the
 * roughly three minute background limit. Play and pause there act on the
 * player directly and flow back to the store through the status listener.
 *
 * Later tracks only update the text and artwork. Activating again rebuilds the
 * media session, and recent Android versions take the foreground state from a
 * service whose session goes. In the background it cannot be started again, so
 * playback runs unprotected until the system kills the app some minutes later.
 * Only a switch between radio and library tracks needs new controls.
 *
 * Next and previous come from our expo-audio patch for every non-live track.
 * The seek buttons stay off: Android gives their slots priority over next and
 * previous, and the lock screen scrubber still seeks. Live radio has neither.
 */
function showOnLockScreen(audio: AudioPlayer, track: Track): void {
  requestNotificationsOnce();
  const isLive = track.isLive ?? false;
  if (lockScreenLive === isLive) {
    audio.updateLockScreenMetadata(lockScreenMetadata(track));
    return;
  }
  audio.setActiveForLockScreen(true, lockScreenMetadata(track), {
    isLiveStream: isLive,
    showSeekForward: false,
    showSeekBackward: false,
  });
  // After the call: if it throws, the next track tries again.
  lockScreenLive = isLive;
}

/** Event our expo-audio patch emits for next and previous from outside the app. */
export const LOCK_SCREEN_SKIP_EVENT = 'lockScreenSkip';

export interface LockScreenSkip {
  direction: 'next' | 'previous';
}

/**
 * Moves through the queue for a next or previous press on the lock screen, the
 * media notification or a Bluetooth or headset button. Live radio has no queue
 * order to follow, so presses during a live stream are ignored (the patch
 * already hides the buttons for it).
 */
export function applyLockScreenSkip(event: LockScreenSkip): void {
  const store = usePlayerStore.getState();
  if (store.currentTrack?.isLive) return;
  if (event.direction === 'next') store.next();
  else if (event.direction === 'previous') store.previous();
}

/** The patched event is not in expo-audio's typed event map. */
function addSkipListener(audio: AudioPlayer, listener: (event: LockScreenSkip) => void) {
  const emitter = audio as unknown as {
    addListener(
      event: typeof LOCK_SCREEN_SKIP_EVENT,
      listener: (event: LockScreenSkip) => void
    ): {
      remove(): void;
    };
  };
  return emitter.addListener(LOCK_SCREEN_SKIP_EVENT, listener);
}

/**
 * Creates the app's single audio player and connects it to the player store:
 * store actions drive the player, player status flows back into the store.
 * Call once at app start; the returned function tears it down again.
 */
export function startPlaybackService(): () => void {
  if (player) return stopPlaybackService;

  // `doNotMix` takes audio focus, so other apps pause and a phone call pauses
  // us; it is also what lock screen controls require.
  setAudioModeAsync({
    playsInSilentMode: true,
    shouldPlayInBackground: true,
    interruptionMode: 'doNotMix',
  }).catch(error => usePlayerStore.getState()._setError(String(error)));

  const audio = createAudioPlayer(null, { updateInterval: STATUS_INTERVAL_MS });
  player = audio;
  const subscription = audio.addListener('playbackStatusUpdate', applyStatus);
  const skipSubscription = addSkipListener(audio, applyLockScreenSkip);

  const detach = attachTransport({
    load: track => {
      audio.replace(trackSource(track));
      showOnLockScreen(audio, track);
    },
    play: () => audio.play(),
    pause: () => audio.pause(),
    seekTo: seconds => {
      audio.seekTo(seconds).catch(() => undefined);
    },
    setVolume: level => {
      audio.volume = level;
    },
    stop: () => {
      audio.pause();
      audio.setActiveForLockScreen(false);
      lockScreenLive = null;
      audio.replace(null);
    },
  });

  // expo-audio keeps playing through the speaker when headphones are
  // unplugged, so pause on Android's "becoming noisy" broadcast ourselves.
  const removeNoisy = addBecomingNoisyListener(() => usePlayerStore.getState().pause());

  teardown = () => {
    removeNoisy();
    detach();
    skipSubscription.remove();
    subscription.remove();
    audio.remove();
  };
  return stopPlaybackService;
}

export function stopPlaybackService(): void {
  teardown?.();
  teardown = null;
  player = null;
  lockScreenLive = null;
}
