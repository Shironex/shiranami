import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useSpeedStore } from '@/stores/useSpeedStore';
import type { Track } from '@/stores/types';

import SpeedPanel from './SpeedPanel';

function reset(): void {
  useSpeedStore.getState().applyPreset('normal');
  usePlaybackStore.setState({ currentTrack: null });
}

beforeEach(reset);
afterEach(reset);

describe('SpeedPanel', () => {
  it('applies a preset, shows it as chosen, and goes back to normal in one press', async () => {
    const user = userEvent.setup();
    render(<SpeedPanel />);
    const normal = screen.getByRole('button', { name: 'Normal' });
    expect(normal).toHaveAttribute('aria-pressed', 'true');

    const slowedReverb = screen.getByRole('button', { name: 'Slowed + reverb' });
    await user.click(slowedReverb);
    expect(useSpeedStore.getState()).toMatchObject({ speed: 0.85, reverb: 0.5 });
    expect(slowedReverb).toHaveAttribute('aria-pressed', 'true');
    expect(normal).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('0.85×')).toBeInTheDocument();
    expect(screen.getByText('50%')).toBeInTheDocument();

    await user.click(normal);
    expect(useSpeedStore.getState()).toMatchObject({ speed: 1, reverb: 0 });
  });

  it('moves the sliders by keyboard and leaves the presets', async () => {
    const user = userEvent.setup();
    render(<SpeedPanel />);

    screen.getByRole('slider', { name: 'Speed' }).focus();
    await user.keyboard('{ArrowLeft}');
    await waitFor(() => expect(useSpeedStore.getState().speed).toBe(0.99));
    await user.keyboard('{Home}');
    await waitFor(() => expect(useSpeedStore.getState().speed).toBe(0.7));

    screen.getByRole('slider', { name: 'Reverb' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(useSpeedStore.getState().reverb).toBe(0.01);
    expect(screen.queryByRole('button', { pressed: true })).not.toBeInTheDocument();
  });

  it('reads the slider values out the way they are shown', () => {
    useSpeedStore.getState().applyPreset('slowedReverb');
    render(<SpeedPanel />);
    const spoken = (name: string) => screen.getByRole('slider', { name });
    expect(spoken('Speed')).toHaveAttribute('aria-valuetext', '0.85×');
    expect(spoken('Reverb')).toHaveAttribute('aria-valuetext', '50%');
  });

  describe('while the speed slider moves', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    function slide(steps: number) {
      const slider = screen.getByRole('slider', { name: 'Speed' });
      slider.focus();
      for (let i = 0; i < steps; i++) fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    }

    it('shows the new speed at once and changes the songs once, at rest', () => {
      const changes = vi.fn();
      const unsubscribe = useSpeedStore.subscribe(changes);
      render(<SpeedPanel />);

      slide(5);
      expect(screen.getByText('0.95×')).toBeInTheDocument();
      expect(changes).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(changes).toHaveBeenCalledOnce();
      expect(useSpeedStore.getState().speed).toBe(0.95);
      unsubscribe();
    });

    it('applies a change at once when the pointer lets go', () => {
      render(<SpeedPanel />);
      slide(3);
      fireEvent.pointerUp(screen.getByRole('slider', { name: 'Speed' }));

      expect(useSpeedStore.getState().speed).toBe(0.97);
    });

    it('applies a change the app was quit on', () => {
      render(<SpeedPanel />);
      slide(3);
      window.dispatchEvent(new Event('pagehide'));

      expect(useSpeedStore.getState().speed).toBe(0.97);
    });

    it('applies a change the panel was closed on', () => {
      const { unmount } = render(<SpeedPanel />);
      slide(3);
      unmount();

      expect(useSpeedStore.getState().speed).toBe(0.97);
    });

    it('lets a preset win over a change still waiting', () => {
      render(<SpeedPanel />);
      slide(3);
      fireEvent.click(screen.getByRole('button', { name: 'Sped up' }));
      act(() => {
        vi.advanceTimersByTime(1000);
      });

      expect(useSpeedStore.getState().speed).toBe(1.2);
    });
  });

  it('says why nothing changes during a stream only', () => {
    const { rerender } = render(<SpeedPanel />);
    const note = 'Radio and previews play at normal speed.';
    expect(screen.queryByText(note)).not.toBeInTheDocument();

    usePlaybackStore.setState({
      currentTrack: { id: 'r', filePath: 'shiranami-radio://station' } as Track,
    });
    rerender(<SpeedPanel />);
    expect(screen.getByText(note)).toBeInTheDocument();
  });
});
