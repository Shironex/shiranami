import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { useTrackLyrics } from '@/hooks/useTrackLyrics';

import LyricsSearchPane from './LyricsSearchPane';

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

describe('LyricsSearchPane', () => {
  it('starts from the cleaned words and leaves an unknown artist out', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <LyricsSearchPane track={TRACK} lyrics={LYRICS} isSaving={false} onPick={() => {}} />
      </QueryClientProvider>
    );

    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Song');
    expect(screen.getByRole('textbox', { name: 'Artist' })).toHaveValue('');
  });
});
