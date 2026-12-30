import type { Meta, StoryObj } from '@storybook/react-vite';
import { within, screen, userEvent, expect } from 'storybook/test';
import { TooltipProvider } from '@/components/ui/tooltip';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useSpeedStore, type SpeedPresetId } from '@/stores/useSpeedStore';
import type { Track } from '@/stores/types';

import SpeedControl from './SpeedControl';

/** The panel is a lazy chunk, slow to arrive the first time on a busy machine. */
const PANEL_LOAD = { timeout: 5000 };

/** Seed the chosen sound and what is playing. */
function seed(preset: SpeedPresetId, filePath = '/music/test.mp3'): void {
  useSpeedStore.getState().applyPreset(preset);
  usePlaybackStore.setState({ currentTrack: { id: 'track-1', filePath } as Track });
}

/**
 * player · SpeedControl. The player's speed button: an icon while songs play as
 * recorded, the speed itself ("0.85×") while they do not. It opens a popover
 * with the presets and the speed and reverb sliders. Reads `useSpeedStore`; the
 * popover content portals to `document.body`, so stories query it via `screen`.
 */
const meta: Meta<typeof SpeedControl> = {
  title: 'player/SpeedControl',
  component: SpeedControl,
  parameters: {
    // The trigger's name includes its visible speed; every slider is labelled.
    a11y: { test: 'error' },
  },
  decorators: [
    Story => (
      <TooltipProvider>
        <div className="flex h-60 items-end justify-center">
          <Story />
        </div>
      </TooltipProvider>
    ),
  ],
};

export default meta;

type Story = StoryObj<typeof SpeedControl>;

/** Normal speed: a quiet icon that opens the panel. */
export const Normal: Story = {
  decorators: [
    Story => {
      seed('normal');
      return <Story />;
    },
  ],
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Speed and reverb' }));
    await expect(
      await screen.findByRole('slider', { name: 'Speed' }, PANEL_LOAD)
    ).toBeInTheDocument();
    await expect(screen.getByRole('button', { name: 'Normal' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  },
};

/** Slowed with reverb: the button reads the speed out, and one press undoes it. */
export const SlowedReverb: Story = {
  decorators: [
    Story => {
      seed('slowedReverb');
      return <Story />;
    },
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Speed 0.85×, reverb 50%' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Normal' }, PANEL_LOAD));
    await expect(useSpeedStore.getState().speed).toBe(1);
    await expect(useSpeedStore.getState().reverb).toBe(0);
  },
};

/** A stream is playing: the button is quiet and the panel says why. */
export const DuringRadio: Story = {
  decorators: [
    Story => {
      seed('slowed', 'shiranami-radio://lofi-girl');
      return <Story />;
    },
  ],
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Speed and reverb' }));
    await expect(
      await screen.findByText('Radio and previews play at normal speed.', {}, PANEL_LOAD)
    ).toBeInTheDocument();
  },
};
