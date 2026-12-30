import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, userEvent, within } from 'storybook/test';
import { lyricsKeys } from '@/hooks/queries/useLyrics';
import { lyricsRepairKeys } from '@/hooks/queries/useLyricsRepair';
import { lyricsSearchKey } from '@/hooks/queries/useLyricsSearch';
import type { Track } from '@/stores/types';
import { useLyricsRepairStore } from '@/stores/useLyricsRepairStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';

import LyricsRepairDialog from './LyricsRepairDialog';

const TRACK: Track = {
  id: 'track-1',
  title: 'Midnight study session',
  artist: 'Lofi Collective',
  album: 'Late Nights',
  duration: 198,
  filePath: '/music/midnight.mp3',
  isFavorite: false,
};

const SYNCED = [
  { time: 2, text: 'Soft rain against the glass' },
  { time: 7, text: 'A candle burning low' },
  { time: 12, text: 'The night is slowing down' },
  { time: 17, text: 'The city hums below' },
  { time: 22, text: 'I keep the window open' },
];

const RESULTS = [
  {
    id: 1,
    title: 'Midnight Study Session',
    artist: 'Lofi Collective',
    album: 'Late Nights',
    durationSeconds: 198,
    syncedLrc: '[00:02.00]Soft rain against the glass\n[00:07.00]A candle burning low',
    plain: 'Soft rain against the glass\nA candle burning low',
  },
  {
    id: 2,
    title: 'Midnight Study Session (Extended Version With A Very Long Name)',
    artist: 'Lofi Collective feat. Nobody In Particular',
    album: 'Late Nights and Early Mornings, Deluxe Edition',
    durationSeconds: 241,
    syncedLrc: null,
    plain: 'Papers on the floor\nThe kettle starts to sing',
  },
];

/** Seeded so nothing here depends on IPC. */
function seededClient(synced: typeof SYNCED | null, plain: string | null = null): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnMount: false, staleTime: Infinity },
    },
  });
  client.setQueryData(lyricsKeys.track(TRACK.id, TRACK.filePath), {
    synced,
    plain,
    source: 'lrclib',
  });
  client.setQueryData(lyricsRepairKeys.track(TRACK.id), {
    choice: 'auto',
    offsetMs: 0,
    searchTitle: 'Midnight study session',
    searchArtist: 'Lofi Collective',
  });
  client.setQueryData(lyricsSearchKey('Midnight study session', 'Lofi Collective'), RESULTS);
  return client;
}

function withClient(client: () => QueryClient): Story['decorators'] {
  return [
    Story => (
      <QueryClientProvider client={client()}>
        <Story />
      </QueryClientProvider>
    ),
  ];
}

/**
 * lyrics · LyricsRepairDialog. Timing and search for one song's lyrics, opened
 * from wherever lyrics are shown.
 */
const meta: Meta<typeof LyricsRepairDialog> = {
  title: 'lyrics/LyricsRepairDialog',
  component: LyricsRepairDialog,
  parameters: { a11y: { test: 'error' } },
  beforeEach: () => {
    usePlaybackStore.setState({ currentTrack: TRACK, currentTime: 8, isPlaying: false });
    useLyricsRepairStore.setState({ track: TRACK });
  },
};

export default meta;

type Story = StoryObj<typeof LyricsRepairDialog>;

/** Timed lyrics open on timing. */
export const Timing: Story = {
  decorators: withClient(() => seededClient(SYNCED)),
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await expect(body.getByRole('dialog')).toBeInTheDocument();
    await expect(body.getByText('No shift')).toBeInTheDocument();
  },
};

/** The search view with results, the likeliest first. */
export const SearchResults: Story = {
  decorators: withClient(() => seededClient(SYNCED)),
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(body.getByRole('button', { name: 'Search', pressed: false }));
    await userEvent.click(body.getAllByRole('button', { name: 'Search' })[1]);
    await expect(await body.findByRole('list', { name: 'Search results' })).toBeInTheDocument();
  },
};

/** A song with no lyrics opens on search. */
export const NoLyrics: Story = {
  decorators: withClient(() => seededClient(null)),
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await expect(body.getByRole('textbox', { name: 'Title' })).toBeInTheDocument();
  },
};

/** Plain lyrics cannot be shifted; timing shows the text instead. */
export const PlainTiming: Story = {
  decorators: withClient(() => seededClient(null, 'Papers on the floor\nThe kettle starts')),
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(body.getByRole('button', { name: 'Timing' }));
    await expect(body.getByText(/not timed/)).toBeInTheDocument();
  },
};
