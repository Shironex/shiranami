import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, type Mock } from 'vitest';
import type { Track } from '@/stores/types';
import { useLyricsRepairStore } from '@/stores/useLyricsRepairStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';

import LyricsRepairDialog from './LyricsRepairDialog';

const TRACK: Track = {
  id: 'track-1',
  title: 'Belgium (Official Video)',
  artist: 'Unknown Artist',
  album: 'Unknown Album',
  duration: 200,
  filePath: '/music/belgium.mp3',
  isFavorite: false,
};

const RESULT = {
  id: 9,
  title: 'Belgium',
  artist: 'Lil Peep',
  album: null,
  durationSeconds: 204,
  syncedLrc: '[00:01.00]First words',
  plain: null,
};

type Mocked = 'fetch' | 'repairGet' | 'repairSearch' | 'repairSetContent' | 'repairSetOffset';

const api = () => window.electronAPI.lyrics as unknown as Record<Mocked, Mock>;

function renderDialog() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <LyricsRepairDialog />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  api().fetch.mockResolvedValue({
    synced: [
      { time: 10, text: 'Line one' },
      { time: 20, text: 'Line two' },
    ],
    plain: null,
    source: 'lrclib',
  });
  api().repairGet.mockResolvedValue({
    choice: 'auto',
    offsetMs: 0,
    searchTitle: 'Belgium',
    searchArtist: '',
  });
  api().repairSearch.mockResolvedValue([RESULT]);
  api().repairSetOffset.mockClear();
  api().repairSetContent.mockClear();
  usePlaybackStore.setState({ currentTrack: TRACK, currentTime: 12.5 });
  useLyricsRepairStore.setState({ track: TRACK });
});

afterEach(() => {
  useLyricsRepairStore.setState({ track: null });
  usePlaybackStore.setState({ currentTrack: null, currentTime: 0 });
});

describe('LyricsRepairDialog', () => {
  it('adds up quick offset steps and stores the last one', async () => {
    const user = userEvent.setup();
    renderDialog();

    const later = await screen.findByRole('button', { name: '0.5 s later' });
    await user.click(later);
    await user.click(later);

    expect(screen.getByText('1 s later')).toBeInTheDocument();
    await waitFor(() => expect(api().repairSetOffset).toHaveBeenLastCalledWith('track-1', 1000));
  });

  it('shifts so the pressed line starts now', async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(await screen.findByRole('button', { name: 'Line one' }));

    expect(screen.getByText('2.5 s later')).toBeInTheDocument();
    // Pressing it again at the same moment changes nothing.
    await user.click(screen.getByRole('button', { name: 'Line one' }));
    await waitFor(() => expect(api().repairSetOffset).toHaveBeenLastCalledWith('track-1', 2500));
  });

  it('does not offer line sync for a song that is not playing', async () => {
    usePlaybackStore.setState({ currentTrack: { ...TRACK, id: 'other' } });
    renderDialog();

    expect(await screen.findByRole('button', { name: 'Line one' })).toBeDisabled();
  });

  it('searches with edited words and saves the picked result', async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(await screen.findByRole('button', { name: 'Search', pressed: false }));
    const artist = screen.getByRole('textbox', { name: 'Artist' });
    await user.type(artist, 'Lil Peep{Enter}');

    expect(api().repairSearch).toHaveBeenCalledWith('Belgium', 'Lil Peep');
    const row = await screen.findByRole('button', { name: 'Use lyrics: Belgium by Lil Peep' });
    expect(screen.getByText('3:24 · 4 s longer')).toBeInTheDocument();
    await user.click(row);

    await waitFor(() =>
      expect(api().repairSetContent).toHaveBeenCalledWith(
        'track-1',
        'picked',
        RESULT.syncedLrc,
        null
      )
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Timing' })).toHaveFocus());
  });

  it('says when a search fails', async () => {
    api().repairSearch.mockRejectedValue(new Error('offline'));
    const user = userEvent.setup();
    renderDialog();

    await user.click(await screen.findByRole('button', { name: 'Search', pressed: false }));
    await user.type(screen.getByRole('textbox', { name: 'Artist' }), '{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't search");
  });

  it('marks a song as having no lyrics and can go back', async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(await screen.findByRole('button', { name: 'No lyrics for this song' }));
    await waitFor(() =>
      expect(api().repairSetContent).toHaveBeenCalledWith('track-1', 'none', undefined, undefined)
    );
    await user.click(await screen.findByRole('button', { name: 'Back to automatic' }));
    await waitFor(() =>
      expect(api().repairSetContent).toHaveBeenLastCalledWith(
        'track-1',
        'auto',
        undefined,
        undefined
      )
    );
  });
});
