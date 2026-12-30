import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useSpeedStore } from '@/stores/useSpeedStore';
import type { Track } from '@/stores/types';

import SpeedControl from './SpeedControl';

function playing(filePath: string): void {
  usePlaybackStore.setState({ currentTrack: { id: 't', filePath } as Track });
}

function renderControl() {
  return render(
    <TooltipProvider>
      <SpeedControl />
    </TooltipProvider>
  );
}

function reset(): void {
  useSpeedStore.getState().applyPreset('normal');
  playing('/music/a.mp3');
}

beforeEach(reset);
afterEach(reset);

describe('SpeedControl', () => {
  it('is a plain button while songs play as recorded', () => {
    renderControl();

    expect(screen.getByRole('button', { name: 'Speed and reverb' })).toHaveTextContent('');
  });

  it('reads the speed out while it is changed', () => {
    useSpeedStore.getState().setSpeed(0.85);
    renderControl();

    expect(screen.getByRole('button', { name: 'Speed 0.85×' })).toHaveTextContent('0.85×');
  });

  it('is lit and named for reverb alone', () => {
    useSpeedStore.getState().setReverb(0.5);
    renderControl();

    const button = screen.getByRole('button', { name: 'Speed 1.00×, reverb 50%' });
    expect(button).toHaveClass('text-primary');
    expect(button).toHaveTextContent('');
  });

  it('claims nothing during a stream, which plays at normal speed', () => {
    useSpeedStore.getState().applyPreset('slowedReverb');
    playing('shiranami-radio://station');
    renderControl();

    const button = screen.getByRole('button', { name: 'Speed and reverb' });
    expect(button).not.toHaveClass('text-primary');
    expect(button).toHaveTextContent('');
  });

  it('opens the panel', async () => {
    const user = userEvent.setup();
    renderControl();

    await user.click(screen.getByRole('button', { name: 'Speed and reverb' }));

    expect(await screen.findByRole('slider', { name: 'Reverb' })).toBeInTheDocument();
  });
});
