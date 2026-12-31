import { beforeEach, describe, expect, it } from 'vitest';
import { SPEED_PRESETS, SPEED_PRESET_IDS, matchSpeedPreset, useSpeedStore } from './useSpeedStore';

const STORE_KEY = 'shiranami.speed-store';

function current() {
  const { speed, reverb } = useSpeedStore.getState();
  return { speed, reverb };
}

async function restore(state: unknown) {
  localStorage.setItem(STORE_KEY, JSON.stringify({ state, version: 1 }));
  await useSpeedStore.persist.rehydrate();
}

beforeEach(() => {
  localStorage.clear();
  useSpeedStore.getState().applyPreset('normal');
});

describe('useSpeedStore', () => {
  it('starts at normal speed with no reverb', () => {
    expect(useSpeedStore.getInitialState()).toMatchObject({ speed: 1, reverb: 0 });
  });

  it.each(SPEED_PRESET_IDS)('applies and recognizes the %s preset', id => {
    useSpeedStore.getState().applyPreset(id);

    expect(current()).toEqual(SPEED_PRESETS[id]);
    expect(matchSpeedPreset(current())).toBe(id);
  });

  it('is no preset once a slider moves', () => {
    useSpeedStore.getState().applyPreset('slowedReverb');
    useSpeedStore.getState().setReverb(0.51);

    expect(matchSpeedPreset(current())).toBeNull();
  });

  it('keeps the speed in range and on whole hundredths', () => {
    const { setSpeed } = useSpeedStore.getState();
    setSpeed(0.2);
    expect(current().speed).toBe(0.7);
    setSpeed(4);
    expect(current().speed).toBe(1.3);
    setSpeed(0.7 + 0.01 * 15);
    expect(current().speed).toBe(0.85);
  });

  it('keeps the reverb between 0 and 1', () => {
    const { setReverb } = useSpeedStore.getState();
    setReverb(-1);
    expect(current().reverb).toBe(0);
    setReverb(7);
    expect(current().reverb).toBe(1);
  });

  it('survives a restart', async () => {
    useSpeedStore.setState({ speed: 0.8, reverb: 0.3 });
    const saved = localStorage.getItem(STORE_KEY)!;
    useSpeedStore.getState().applyPreset('normal');
    localStorage.setItem(STORE_KEY, saved);
    await useSpeedStore.persist.rehydrate();

    expect(current()).toEqual({ speed: 0.8, reverb: 0.3 });
  });

  it('repairs damaged storage instead of playing at a broken speed', async () => {
    await restore({ speed: 'fast', reverb: 'lots' });
    expect(current()).toEqual({ speed: 1, reverb: 0 });

    await restore({ speed: 0, reverb: 40 });
    expect(current()).toEqual({ speed: 0.7, reverb: 1 });

    await restore({ speed: null });
    expect(current()).toEqual({ speed: 1, reverb: 0 });
  });

  it.each(['', '0.8', false, true, [], [0.8], {}])('takes %j for no number at all', async junk => {
    await restore({ speed: junk, reverb: junk });
    expect(current()).toEqual({ speed: 1, reverb: 0 });
  });
});
