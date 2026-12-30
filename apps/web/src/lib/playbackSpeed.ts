import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { NORMAL_SPEED, matchSpeedPreset, useSpeedStore } from '@/stores/useSpeedStore';
import { isRadioTrack } from '@/lib/utils';

/** Just enough of a track to tell a library song from a stream. */
interface IPlayable {
  readonly filePath: string;
}

/**
 * Whether speed and reverb apply to a track. Radio and search previews (both
 * played through the radio proxy) never take part: a live stream cannot run
 * faster than it arrives, and a preview has to sound like the song.
 */
export function followsSpeed(track: IPlayable | null | undefined): boolean {
  return !!track && !isRadioTrack(track.filePath);
}

/**
 * Put a deck on `speed` with pitch following it, like a record.
 *
 * `defaultPlaybackRate` is the one that lasts: the media load algorithm resets
 * `playbackRate` to it, so it has to be set before a new `src` or the deck
 * starts at the wrong speed. `webkitPreservesPitch` is the name older WebKit
 * knows the pitch switch by.
 */
export function setDeckSpeed(audio: HTMLAudioElement, speed: number): void {
  const deck = audio as HTMLAudioElement & { webkitPreservesPitch?: boolean };
  deck.preservesPitch = false;
  if ('webkitPreservesPitch' in deck) deck.webkitPreservesPitch = false;
  deck.defaultPlaybackRate = speed;
  deck.playbackRate = speed;
}

/** The speed the current track really plays at (1 for streams). */
export function getEffectiveSpeed(): number {
  return followsSpeed(usePlaybackStore.getState().currentTrack)
    ? useSpeedStore.getState().speed
    : NORMAL_SPEED;
}

/** Whether speed and reverb apply to the current track, reactive. */
export function useFollowsSpeed(): boolean {
  return usePlaybackStore(s => followsSpeed(s.currentTrack));
}

/** {@link getEffectiveSpeed}, reactive. */
export function useEffectiveSpeed(): number {
  const speed = useSpeedStore(s => s.speed);
  return useFollowsSpeed() ? speed : NORMAL_SPEED;
}

/** Whether speed or reverb is changing how the current track sounds, reactive. */
export function useSpeedActive(): boolean {
  const isOn = useSpeedStore(s => matchSpeedPreset(s) !== 'normal');
  return useFollowsSpeed() && isOn;
}
