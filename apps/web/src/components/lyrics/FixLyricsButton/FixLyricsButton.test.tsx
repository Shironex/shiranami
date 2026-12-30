import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { Track } from '@/stores/types';
import { useLyricsRepairStore } from '@/stores/useLyricsRepairStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';

import FixLyricsButton from './FixLyricsButton';

const TRACK: Track = {
  id: 'track-1',
  title: 'Song',
  artist: 'Artist',
  album: 'Album',
  duration: 100,
  filePath: '/music/song.mp3',
  isFavorite: false,
};

function renderButton() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <FixLyricsButton variant="empty" />
    </QueryClientProvider>
  );
}

afterEach(() => {
  usePlaybackStore.setState({ currentTrack: null });
  useLyricsRepairStore.setState({ track: null });
});

describe('FixLyricsButton', () => {
  it('opens repair for the playing song', async () => {
    usePlaybackStore.setState({ currentTrack: TRACK });
    renderButton();

    await userEvent.click(screen.getByRole('button', { name: 'Search lyrics' }));

    expect(useLyricsRepairStore.getState().track?.id).toBe('track-1');
  });

  it('is absent for a radio stream', () => {
    usePlaybackStore.setState({
      currentTrack: { ...TRACK, filePath: 'shiranami-radio://station' },
    });
    const { container } = renderButton();

    expect(container).toBeEmptyDOMElement();
  });
});
