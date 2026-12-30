import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { useInterfaceStore } from '@/stores/useInterfaceStore';
import { useSpeedStore } from '@/stores/useSpeedStore';
import { useShowSpeedControl } from './useShowSpeedControl';

afterEach(() => {
  useInterfaceStore.setState({ playerSpeed: true });
  useSpeedStore.getState().applyPreset('normal');
});

it('follows the setting, but never hides the way back to normal', () => {
  const { result } = renderHook(() => useShowSpeedControl());
  expect(result.current).toBe(true);

  act(() => useInterfaceStore.setState({ playerSpeed: false }));
  expect(result.current).toBe(false);

  act(() => useSpeedStore.getState().setReverb(0.2));
  expect(result.current).toBe(true);
});
