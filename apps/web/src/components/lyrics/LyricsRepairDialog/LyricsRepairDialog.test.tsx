import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, type Mock } from 'vitest';
import type { Track } from '@/stores/types';
import { useLyricsRepairStore } from '@/stores/useLyricsRepairStore';
import { currentTimeRef, usePlaybackStore } from '@/stores/usePlaybackStore';
import { useViewStore } from '@/stores/useViewStore';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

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
  currentTimeRef.current = 12.5;
  useViewStore.setState({ activeView: 'library', rightPanel: 'lyrics' });
});

/** A promise the test settles itself. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

function Shortcuts() {
  useKeyboardShortcuts();
  return null;
}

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
    expect(screen.getByRole('button', { name: 'Timing', pressed: true })).toHaveFocus();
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

  it('reads the playing position from the frame clock, not the throttled store', async () => {
    currentTimeRef.current = 12.7;
    const user = userEvent.setup();
    renderDialog();

    await user.click(await screen.findByRole('button', { name: 'Line one' }));

    expect(screen.getByText('2.7 s later')).toBeInTheDocument();
  });

  it('moves to timing after a pick on a song that had no timed lyrics', async () => {
    const refetch = deferred<unknown>();
    api()
      .fetch.mockResolvedValueOnce({ synced: null, plain: null, source: null })
      .mockReturnValue(refetch.promise);
    const user = userEvent.setup();
    renderDialog();

    await user.type(await screen.findByRole('textbox', { name: 'Artist' }), 'Lil Peep{Enter}');
    await user.click(
      await screen.findByRole('button', { name: 'Use lyrics: Belgium by Lil Peep' })
    );
    // The new lyrics take a while, as they would from the database and back.
    await act(() => new Promise(done => setTimeout(done, 50)));
    await act(async () =>
      refetch.resolve({
        synced: [{ time: 1, text: 'First words' }],
        plain: null,
        source: 'lrclib',
      })
    );

    expect(await screen.findByRole('button', { name: 'First words' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Timing', pressed: true })).toHaveFocus();
  });

  it('keeps the search and its words when saving a pick fails', async () => {
    api().fetch.mockResolvedValue({ synced: null, plain: null, source: null });
    api().repairSetContent.mockRejectedValueOnce(new Error('disk'));
    const user = userEvent.setup();
    renderDialog();

    await user.type(await screen.findByRole('textbox', { name: 'Artist' }), 'Lil Peep{Enter}');
    await user.click(
      await screen.findByRole('button', { name: 'Use lyrics: Belgium by Lil Peep' })
    );
    await waitFor(() => expect(api().repairSetContent).toHaveBeenCalled());

    expect(screen.getByRole('textbox', { name: 'Artist' })).toHaveValue('Lil Peep');
  });

  it('does not let an earlier offset write land after a content write', async () => {
    const offset = deferred<void>();
    api().repairSetOffset.mockReturnValueOnce(offset.promise);
    const user = userEvent.setup();
    renderDialog();

    await user.click(await screen.findByRole('button', { name: '0.5 s later' }));
    await user.click(screen.getByRole('button', { name: 'No lyrics for this song' }));
    expect(api().repairSetContent).not.toHaveBeenCalled();

    offset.resolve();
    await waitFor(() => expect(api().repairSetContent).toHaveBeenCalled());
  });

  it('holds every shift control while the lyrics are being changed', async () => {
    const saving = deferred<void>();
    api().repairSetContent.mockReturnValueOnce(saving.promise);
    api().repairGet.mockResolvedValue({
      choice: 'auto',
      offsetMs: 500,
      searchTitle: '',
      searchArtist: '',
    });
    const user = userEvent.setup();
    renderDialog();
    await screen.findByText('0.5 s later', { selector: 'p' });

    await user.click(screen.getByRole('button', { name: 'No lyrics for this song' }));

    for (const name of ['0.5 s later', '0.1 s earlier', 'Reset', 'Line one']) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
    saving.resolve();
  });

  it('is done saving before the lyrics have been fetched again', async () => {
    api()
      .fetch.mockResolvedValueOnce({ synced: null, plain: 'Words', source: 'lrclib' })
      .mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    renderDialog();

    await user.click(await screen.findByRole('button', { name: 'No lyrics for this song' }));

    const back = await screen.findByRole('button', { name: 'Back to automatic' });
    await waitFor(() => expect(back).toBeEnabled());
  });

  it('keeps the newer search when an older one answers late', async () => {
    const slow = deferred<(typeof RESULT)[]>();
    api()
      .repairSearch.mockReturnValueOnce(slow.promise)
      .mockResolvedValue([{ ...RESULT, id: 2, title: 'Newer' }]);
    const user = userEvent.setup();
    renderDialog();

    await user.click(await screen.findByRole('button', { name: 'Search', pressed: false }));
    const artist = screen.getByRole('textbox', { name: 'Artist' });
    await user.type(artist, 'first{Enter}');
    await user.clear(artist);
    await user.type(artist, 'second{Enter}');
    await screen.findByRole('button', { name: 'Use lyrics: Newer by Lil Peep' });

    await act(async () => slow.resolve([{ ...RESULT, title: 'Older' }]));

    expect(screen.getByRole('button', { name: 'Use lyrics: Newer by Lil Peep' })).toBeVisible();
    expect(screen.queryByText(/Older/)).not.toBeInTheDocument();
  });

  it('is the only thing Escape and the number keys act on while open', async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Shortcuts />
        <LyricsRepairDialog />
      </QueryClientProvider>
    );
    await screen.findByRole('dialog');

    await user.keyboard('2');
    expect(useViewStore.getState().activeView).toBe('library');

    await user.keyboard('{Escape}');
    expect(useLyricsRepairStore.getState().track).toBeNull();
    expect(useViewStore.getState().rightPanel).toBe('lyrics');

    await user.keyboard('{Escape}');
    expect(useViewStore.getState().rightPanel).toBeNull();
  });

  it('leaves Escape to an open popover, without blocking other keys behind it', async () => {
    useLyricsRepairStore.setState({ track: null });
    const user = userEvent.setup();
    render(
      <>
        <Shortcuts />
        <Popover defaultOpen>
          <PopoverTrigger>Open</PopoverTrigger>
          <PopoverContent>Inside</PopoverContent>
        </Popover>
      </>
    );

    await user.keyboard('2');
    expect(useViewStore.getState().activeView).toBe('playlists');
    useViewStore.setState({ rightPanel: 'lyrics' });

    await user.keyboard('{Escape}');
    expect(screen.queryByText('Inside')).not.toBeInTheDocument();
    expect(useViewStore.getState().rightPanel).toBe('lyrics');
  });
});
