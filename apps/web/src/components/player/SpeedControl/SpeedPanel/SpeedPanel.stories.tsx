import type { Meta, StoryObj } from '@storybook/react-vite';
import { within, userEvent, expect } from 'storybook/test';
import { useSpeedStore } from '@/stores/useSpeedStore';

import SpeedPanel from './SpeedPanel';

/**
 * player · SpeedPanel. The content of the speed popover: four presets as toggle
 * buttons over a speed slider (0.70× to 1.30×, normal in the middle) and a
 * reverb slider. Reads and writes `useSpeedStore`.
 */
const meta: Meta<typeof SpeedPanel> = {
  title: 'player/SpeedPanel',
  component: SpeedPanel,
  parameters: { a11y: { test: 'error' } },
  decorators: [
    Story => (
      <div className="w-[256px] p-3">
        <Story />
      </div>
    ),
  ],
};

export default meta;

type Story = StoryObj<typeof SpeedPanel>;

/** Presets drive both sliders. */
export const Presets: Story = {
  decorators: [
    Story => {
      useSpeedStore.getState().applyPreset('normal');
      return <Story />;
    },
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Slowed + reverb' }));
    await expect(canvas.getByRole('slider', { name: 'Speed' })).toHaveAttribute(
      'aria-valuenow',
      '0.85'
    );
    await expect(canvas.getByRole('slider', { name: 'Reverb' })).toHaveAttribute(
      'aria-valuenow',
      '0.5'
    );
  },
};

/** A mix of the user's own: no preset is marked. */
export const Custom: Story = {
  decorators: [
    Story => {
      useSpeedStore.setState({ speed: 0.92, reverb: 0.25 });
      return <Story />;
    },
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('0.92×')).toBeInTheDocument();
    await expect(canvas.queryByRole('button', { pressed: true })).not.toBeInTheDocument();
  },
};
