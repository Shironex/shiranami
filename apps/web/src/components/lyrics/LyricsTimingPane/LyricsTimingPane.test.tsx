import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { useTrackLyrics } from '@/hooks/useTrackLyrics';

import LyricsTimingPane from './LyricsTimingPane';

const TRACK = {
  id: 'track-1',
  title: 'Song',
  artist: 'Artist',
  album: 'Album',
  duration: 100,
  filePath: '/music/song.mp3',
  isFavorite: false,
};

const LYRICS: ReturnType<typeof useTrackLyrics> = {
  synced: null,
  plain: 'Only words',
  source: 'lrclib',
  choice: 'auto',
  offsetMs: 0,
  searchTitle: 'Song',
  searchArtist: '',
  isLoading: false,
  isError: false,
  refetch: () => Promise.reject(new Error('unused')),
};

describe('LyricsTimingPane', () => {
  it('shows untimed lyrics with no shift controls', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <LyricsTimingPane track={TRACK} lyrics={LYRICS} isSaving={false} />
      </QueryClientProvider>
    );

    expect(screen.getByText('Only words')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '0.5 s later' })).not.toBeInTheDocument();
  });
});
