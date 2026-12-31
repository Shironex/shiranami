import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { DownloadQueueItem } from '@shiranami/contracts';

vi.mock('@/lib/platform', () => ({ IS_ELECTRON: true }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/lib/i18n', () => ({ default: { t: (key: string) => key } }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

const imports = vi.hoisted(() => ({ importTrack: vi.fn(), importTracks: vi.fn() }));
vi.mock('@/hooks/useTrackImport', () => ({ useTrackImport: () => imports }));

import { toast } from 'sonner';
import { useDownloadQueueImporter } from '@/hooks/useDownloadQueueImporter';
import { useDownloadQueueStore } from '@/stores/useDownloadQueueStore';

const { markDownloadsImported } = window.electronAPI.downloader;
const { cacheYoutubeId } = window.electronAPI.share;

function splitMix(overrides: Partial<DownloadQueueItem> = {}): DownloadQueueItem {
  return {
    id: 'mix',
    url: 'https://youtu.be/mix',
    youtubeId: 'mix',
    title: 'Mix',
    status: 'done',
    progress: 100,
    enqueuedAt: 0,
    finishedAt: Date.now(),
    chapters: [1, 2].map(index => ({
      index,
      title: '',
      startMs: 0,
      endMs: 1,
      filePath: `/mix/0${index}.mp3`,
    })),
    ...overrides,
  };
}

const show = (item: DownloadQueueItem) =>
  act(() =>
    useDownloadQueueStore
      .getState()
      .applySnapshot({ items: [item], maxConcurrency: 3, activeCount: 0, paused: false })
  );

describe('importing a video that was split into songs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(markDownloadsImported).mockResolvedValue(undefined);
    useDownloadQueueStore.setState({ items: [] });
    renderHook(() => useDownloadQueueImporter());
  });

  it('imports every song once and shows one toast', async () => {
    imports.importTracks.mockResolvedValue({ added: 2, failed: 0 });
    show(splitMix({ status: 'converting' }));
    expect(imports.importTracks).not.toHaveBeenCalled();

    show(splitMix());
    show(splitMix());
    await waitFor(() => expect(markDownloadsImported).toHaveBeenCalledWith(['mix']));

    expect(imports.importTracks).toHaveBeenCalledExactlyOnceWith(['/mix/01.mp3', '/mix/02.mp3']);
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(imports.importTrack).not.toHaveBeenCalled();
    // One id for many songs would make each of them share the whole mix.
    expect(cacheYoutubeId).not.toHaveBeenCalled();
  });

  it('has the imported songs recorded even when one could not be imported', async () => {
    imports.importTracks.mockResolvedValue({ added: 1, failed: 1 });
    show(splitMix());
    await waitFor(() => expect(markDownloadsImported).toHaveBeenCalledWith(['mix']));
    expect(toast.success).toHaveBeenCalledWith('addedTracks');
    expect(toast.error).toHaveBeenCalledWith('songsNotImported');
  });

  it('does not complain again when a retry at a later start fails too', async () => {
    imports.importTracks.mockResolvedValue({ added: 0, failed: 1 });
    show(splitMix({ finishedAt: 1 }));
    await waitFor(() => expect(markDownloadsImported).toHaveBeenCalledWith(['mix']));
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
  });

  it('says so when the library had every song already', async () => {
    imports.importTracks.mockResolvedValue({ added: 0, failed: 0 });
    show(splitMix());
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith('trackAlreadyInLibrary'));
    expect(markDownloadsImported).toHaveBeenCalledWith(['mix']);
  });
});
