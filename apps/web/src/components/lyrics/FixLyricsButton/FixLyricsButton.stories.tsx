import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, within } from 'storybook/test';
import { TooltipProvider } from '@/components/ui/tooltip';
import { lyricsRepairKeys } from '@/hooks/queries/useLyricsRepair';
import { usePlaybackStore } from '@/stores/usePlaybackStore';

import FixLyricsButton from './FixLyricsButton';

function client(): QueryClient {
  const seeded = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnMount: false, staleTime: Infinity } },
  });
  seeded.setQueryData(lyricsRepairKeys.track('track-1'), {
    choice: 'none',
    offsetMs: 0,
    searchTitle: 'Song',
    searchArtist: 'Artist',
  });
  return seeded;
}

const meta: Meta<typeof FixLyricsButton> = {
  title: 'lyrics/FixLyricsButton',
  component: FixLyricsButton,
  parameters: { a11y: { test: 'error' } },
  decorators: [
    Story => (
      <QueryClientProvider client={client()}>
        <TooltipProvider>
          <Story />
        </TooltipProvider>
      </QueryClientProvider>
    ),
  ],
  beforeEach: () => {
    usePlaybackStore.setState({
      currentTrack: {
        id: 'track-1',
        title: 'Song',
        artist: 'Artist',
        album: 'Album',
        duration: 100,
        filePath: '/music/song.mp3',
        isFavorite: false,
      },
    });
  },
};

export default meta;

type Story = StoryObj<typeof FixLyricsButton>;

export const Icon: Story = {
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByRole('button', { name: 'Fix lyrics' })
    ).toBeInTheDocument();
  },
};

export const EmptyAfterNoLyrics: Story = {
  args: { variant: 'empty' },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(/no lyrics/)).toBeInTheDocument();
  },
};
