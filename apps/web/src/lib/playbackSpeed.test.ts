import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useSpeedStore } from '@/stores/useSpeedStore';
import type { Track } from '@/stores/types';
import { followsSpeed, getEffectiveSpeed, setDeckSpeed, useEffectiveSpeed } from './playbackSpeed';

const song = { filePath: '/music/a.mp3' } as Track;
const stream = { filePath: 'shiranami-radio://station' } as Track;

afterEach(() => {
  usePlaybackStore.setState({ currentTrack: null });
  useSpeedStore.getState().applyPreset('normal');
});

describe('followsSpeed', () => {
  it('is true for library songs only', () => {
    expect(followsSpeed(song)).toBe(true);
    expect(followsSpeed(stream)).toBe(false);
    expect(followsSpeed(null)).toBe(false);
  });
});

describe('the effective speed', () => {
  it('is the setting for a song and normal for a stream or nothing', () => {
    useSpeedStore.getState().setSpeed(0.8);
    expect(getEffectiveSpeed()).toBe(1);

    usePlaybackStore.setState({ currentTrack: song });
    expect(getEffectiveSpeed()).toBe(0.8);
    expect(renderHook(() => useEffectiveSpeed()).result.current).toBe(0.8);

    usePlaybackStore.setState({ currentTrack: stream });
    expect(getEffectiveSpeed()).toBe(1);
    expect(renderHook(() => useEffectiveSpeed()).result.current).toBe(1);
  });
});

describe('setDeckSpeed', () => {
  it('sets the lasting and the current rate, with the pitch following', () => {
    const deck = { preservesPitch: true, defaultPlaybackRate: 1, playbackRate: 1 };
    setDeckSpeed(deck as HTMLAudioElement, 0.8);

    expect(deck).toEqual({ preservesPitch: false, defaultPlaybackRate: 0.8, playbackRate: 0.8 });
  });

  it('also uses the prefixed pitch switch where that is the one there is', () => {
    const deck = { webkitPreservesPitch: true };
    setDeckSpeed(deck as unknown as HTMLAudioElement, 1.2);

    expect(deck.webkitPreservesPitch).toBe(false);
  });
});
