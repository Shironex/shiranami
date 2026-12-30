import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, userEvent, within } from 'storybook/test';
import { lyricsKeys } from '@/hooks/queries/useLyrics';
import { lyricsRepairKeys } from '@/hooks/queries/useLyricsRepair';
import { lyricsSearchKey } from '@/hooks/queries/useLyricsSearch';
import { useTrackLyrics } from '@/hooks/useTrackLyrics';
import type { Track } from '@/stores/types';
import { usePlaybackStore } from '@/stores/usePlaybackStore';

import LyricsSearchPane from './LyricsSearchPane';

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

/** The pane takes the shared lyrics view as a prop; build it the real way. */
function Harness() {
  const lyrics = useTrackLyrics(TRACK);
  return (
    <div className="flex h-[28rem] w-[26rem] flex-col">
      <LyricsSearchPane track={TRACK} lyrics={lyrics} isSaving={false} onPick={() => {}} />
    </div>
  );
}

const meta: Meta<typeof LyricsSearchPane> = {
  title: 'lyrics/LyricsSearchPane',
  component: LyricsSearchPane,
  parameters: { a11y: { test: 'error' } },
  decorators: [
    () => (
      <QueryClientProvider client={seededClient(SYNCED)}>
        <Harness />
      </QueryClientProvider>
    ),
  ],
  beforeEach: () => {
    usePlaybackStore.setState({ currentTrack: TRACK, currentTime: 8, isPlaying: false });
  },
};

export default meta;

type Story = StoryObj<typeof LyricsSearchPane>;

export const Default: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Search' }));
    await expect(await canvas.findByRole('list', { name: 'Search results' })).toBeInTheDocument();
  },
};
