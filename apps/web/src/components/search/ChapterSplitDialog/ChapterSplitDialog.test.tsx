import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@/lib/i18n';
import { useChapterSplitStore, type ChapterPrompt } from '@/stores/useChapterSplitStore';

import ChapterSplitDialog from './ChapterSplitDialog';

const enqueueDownload = vi.mocked(window.electronAPI.downloader.enqueueDownload);
const chapter = (index: number, title = `Song ${index}`) => ({
  index,
  title,
  startMs: index * 60_000,
  endMs: index * 60_000 + 61_000,
});
const input = { url: 'https://youtu.be/mix', title: 'Night mix' };

function ask(overrides: Partial<ChapterPrompt> = {}) {
  const prompt = {
    input,
    chapters: [chapter(1), chapter(2, '  '), chapter(3)],
    owned: [],
    canSplit: true,
    ...overrides,
  };
  act(() => useChapterSplitStore.setState({ prompt, open: true }));
}

describe('ChapterSplitDialog', () => {
  beforeEach(() => {
    enqueueDownload.mockClear();
    enqueueDownload.mockResolvedValue('item');
    useChapterSplitStore.setState({ prompt: null, open: false, waiting: [] });
    render(<ChapterSplitDialog />);
  });

  it('downloads only the ticked chapters', async () => {
    ask();
    await userEvent.click(screen.getByRole('checkbox', { name: /Chapter 2/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save 2 songs' }));

    expect(enqueueDownload).toHaveBeenCalledExactlyOnceWith({
      ...input,
      chapters: [chapter(1), chapter(3)],
    });
    expect(useChapterSplitStore.getState().open).toBe(false);
  });

  it('downloads one file without chapters when asked to', async () => {
    ask();
    await userEvent.click(screen.getByRole('button', { name: 'Save as one file' }));
    expect(enqueueDownload).toHaveBeenCalledExactlyOnceWith(input);
  });

  it('downloads nothing when it is closed or a stray Enter reaches it', async () => {
    ask();
    await userEvent.keyboard('{Enter}');
    expect(useChapterSplitStore.getState().open).toBe(true);
    await userEvent.keyboard('{Escape}');
    expect(useChapterSplitStore.getState().open).toBe(false);
    expect(enqueueDownload).not.toHaveBeenCalled();
  });

  it('never sends a chapter the library already holds', async () => {
    ask({ owned: [1] });
    expect(screen.queryByRole('checkbox', { name: /Song 1/ })).toBeNull();
    expect(screen.getByText('Song 1').closest('label')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Deselect All' }));
    await userEvent.click(screen.getByRole('button', { name: 'Select All' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save 2 songs' }));
    expect(enqueueDownload.mock.calls[0][0].chapters?.map(({ index }) => index)).toEqual([2, 3]);
  });

  it('starts the next question with everything ticked again', async () => {
    ask();
    await userEvent.click(screen.getByRole('button', { name: 'Deselect All' }));
    ask({ input: { ...input, title: 'Another mix' } });
    expect(screen.getByRole('button', { name: 'Save 3 songs' })).toBeEnabled();
  });

  it('takes the focus for the next question, so Enter pressed twice answers one', async () => {
    ask();
    const next = { input: { ...input, url: 'https://youtu.be/b', title: 'B' }, owned: [] };
    useChapterSplitStore.setState({
      waiting: [{ ...next, chapters: [chapter(1), chapter(2)], canSplit: true }],
    });
    screen.getByRole('button', { name: 'Save as one file' }).focus();
    await userEvent.keyboard('{Enter}{Enter}');

    expect(await screen.findByText('B')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(enqueueDownload).toHaveBeenCalledExactlyOnceWith(input);
    expect(useChapterSplitStore.getState().open).toBe(true);
  });

  it('offers one file only when songs cannot be cut', () => {
    ask({ canSplit: false });
    expect(screen.getByText(/own ffmpeg/)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /songs/ })).toBeNull();
  });
});
