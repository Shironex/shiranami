import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, type Mock } from 'vitest';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useLyricsView } from './useLyricsView';

const TRACK = {
  id: 'track-1',
  title: 'Song',
  artist: 'Artist',
  album: 'Album',
  duration: 100,
  filePath: '/music/song.mp3',
  isFavorite: false,
};

const api = () => window.electronAPI.lyrics as unknown as Record<'fetch' | 'repairGet', Mock>;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  api().fetch.mockClear();
  api().fetch.mockResolvedValue({
    synced: [
      { time: 1, text: 'One' },
      { time: 10, text: 'Two' },
    ],
    plain: null,
    source: 'lrclib',
  });
  api().repairGet.mockResolvedValue({
    choice: 'auto',
    offsetMs: -2000,
    searchTitle: '',
    searchArtist: '',
  });
  usePlaybackStore.setState({ currentTrack: TRACK, currentTime: 0 });
});

afterEach(() => {
  usePlaybackStore.setState({ currentTrack: null });
});

describe('useLyricsView', () => {
  it('asks for lyrics by the library row, so a repair can answer', async () => {
    renderHook(() => useLyricsView(), { wrapper });

    await waitFor(() =>
      expect(api().fetch).toHaveBeenCalledWith(
        'Song',
        'Artist',
        'Album',
        100,
        '/music/song.mp3',
        'track-1'
      )
    );
  });

  it('applies an earlier shift, and never seeks before the start', async () => {
    const { result } = renderHook(() => useLyricsView(), { wrapper });
    await waitFor(() => expect(result.current.synced?.map(line => line.time)).toEqual([-1, 8]));

    usePlaybackStore.setState({ currentTime: 5 });
    act(() => result.current.handleLineClick(result.current.synced![0].time));
    expect(usePlaybackStore.getState().currentTime).toBe(0);

    act(() => result.current.handleLineClick(result.current.synced![1].time));
    expect(usePlaybackStore.getState().currentTime).toBe(8);
  });
});
