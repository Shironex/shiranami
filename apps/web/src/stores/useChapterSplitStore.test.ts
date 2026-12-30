import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChapterLookup } from '@shiranami/contracts';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('@/lib/i18n', () => ({ default: { t: (key: string) => key } }));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import { toast } from 'sonner';
import { useChapterSplitStore } from './useChapterSplitStore';

const downloader = window.electronAPI.downloader;
const findChapters = vi.mocked(downloader.findChapters);
const enqueueDownload = vi.mocked(downloader.enqueueDownload);
const store = () => useChapterSplitStore.getState();

const HOUR = 3600;
const mix = (id = 'mix') => ({ url: `https://youtu.be/${id}`, youtubeId: id, title: id });
const chapter = (index: number) => ({
  index,
  title: `Song ${index}`,
  startMs: (index - 1) * 60_000,
  endMs: index * 60_000,
});
const found: ChapterLookup = {
  chapters: [chapter(1), chapter(2), chapter(3)],
  owned: [],
  canSplit: true,
};
const nothing: ChapterLookup = { chapters: [], owned: [], canSplit: true };

/** A look-up that waits until the test lets it finish. */
function pendingLookup() {
  let finish!: (lookup: ChapterLookup) => void;
  findChapters.mockReturnValueOnce(new Promise(resolve => (finish = resolve)));
  return (lookup: ChapterLookup) => finish(lookup);
}

describe('useChapterSplitStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findChapters.mockResolvedValue(found);
    enqueueDownload.mockResolvedValue('item');
    vi.mocked(downloader.cancelFindChapters).mockResolvedValue(undefined);
    useChapterSplitStore.setState({ checking: new Map(), prompt: null, open: false, waiting: [] });
  });

  it.each([1, 210, 600])('downloads a %i second video without a look-up', async seconds => {
    await store().startDownload(mix(), seconds);
    expect(findChapters).not.toHaveBeenCalled();
    expect(enqueueDownload).toHaveBeenCalledWith(mix());
  });

  it.each([601, 0, Number.NaN])('asks about a video of %d seconds', async seconds => {
    await store().startDownload(mix(), seconds);
    expect(findChapters).toHaveBeenCalledWith(expect.any(String), mix().url, 'mix');
    expect(store().open).toBe(true);
    expect(store().prompt).toMatchObject({ input: mix(), chapters: found.chapters });
    expect(enqueueDownload).not.toHaveBeenCalled();
  });

  it('saves one file when there are no chapters, and when the look-up fails', async () => {
    findChapters.mockResolvedValueOnce(nothing);
    await store().startDownload(mix('a'), HOUR);
    findChapters.mockRejectedValueOnce(new Error('offline'));
    await store().startDownload(mix('b'), HOUR);

    expect(enqueueDownload.mock.calls).toEqual([[mix('a')], [mix('b')]]);
    expect(store().open).toBe(false);
    expect(store().checking.size).toBe(0);
  });

  it('downloads nothing after a cancelled look-up, even when it still answers', async () => {
    const finish = pendingLookup();
    const started = store().startDownload(mix(), HOUR);
    const lookup = store().checking.get(mix().url);
    expect(lookup).toBeDefined();

    store().cancelCheck(mix().url);
    expect(downloader.cancelFindChapters).toHaveBeenCalledWith(lookup);
    finish(found);
    await started;

    expect(store().open).toBe(false);
    expect(enqueueDownload).not.toHaveBeenCalled();
  });

  it('keeps a second look-up apart from the cancelled first one', async () => {
    const finishFirst = pendingLookup();
    const first = store().startDownload(mix(), HOUR);
    store().cancelCheck(mix().url);
    const finishSecond = pendingLookup();
    const second = store().startDownload(mix(), HOUR);

    finishFirst(nothing);
    await first;
    expect(store().checking.has(mix().url)).toBe(true);

    finishSecond(found);
    await second;
    expect(store().open).toBe(true);
    expect(enqueueDownload).not.toHaveBeenCalled();
  });

  it('looks a video up once when it is clicked twice', async () => {
    const finish = pendingLookup();
    const first = store().startDownload(mix(), HOUR);
    await store().startDownload(mix(), HOUR);
    finish(nothing);
    await first;
    expect(findChapters).toHaveBeenCalledTimes(1);
    expect(enqueueDownload).toHaveBeenCalledTimes(1);
  });

  it('downloads what was answered, once', async () => {
    await store().startDownload(mix(), HOUR);
    store().answer([chapter(2)]);
    store().answer();
    expect(enqueueDownload.mock.calls).toEqual([[{ ...mix(), chapters: [chapter(2)] }]]);
    // Still there, so the dialog keeps its content while it fades out.
    expect(store().prompt).not.toBeNull();
  });

  it('asks about the next video a moment after an answer, so a double click cannot reach it', async () => {
    vi.useFakeTimers();
    await store().startDownload(mix('a'), HOUR);
    await store().startDownload(mix('b'), HOUR);

    store().answer();
    store().answer();
    // Found in between: it comes after the one that already waits.
    await store().startDownload(mix('c'), HOUR);
    expect(store()).toMatchObject({ open: false, prompt: { input: mix('a') } });

    vi.runAllTimers();
    expect(store()).toMatchObject({ open: true, prompt: { input: mix('b') } });
    store().dismiss();
    vi.runAllTimers();
    expect(store()).toMatchObject({ open: true, prompt: { input: mix('c') }, waiting: [] });
    store().dismiss();
    vi.runAllTimers();

    expect(store().open).toBe(false);
    expect(enqueueDownload.mock.calls).toEqual([[mix('a')]]);
    vi.useRealTimers();
  });

  it('says so when the queue refuses the download', async () => {
    enqueueDownload.mockRejectedValueOnce(new Error('no'));
    await store().startDownload(mix(), 100);
    expect(toast.error).toHaveBeenCalledWith('failedQueueDownload');
  });
});
