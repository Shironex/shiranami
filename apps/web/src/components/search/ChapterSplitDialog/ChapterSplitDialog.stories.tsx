import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen, userEvent, waitFor, within } from 'storybook/test';
import type { DownloadChapter } from '@shiranami/contracts';
import { useChapterSplitStore, type ChapterPrompt } from '@/stores/useChapterSplitStore';

import ChapterSplitDialog from './ChapterSplitDialog';

const SONGS: readonly (readonly [string, number])[] = [
  ['Kiyoshi Amano - Paper Umbrella', 187],
  ['Lanterns Over Ueno', 164],
  ['Hotaru & Finch - Slow Ferry Home', 221],
  ['', 143],
  ['Second Floor Window (Rain Take)', 198],
  ['Mira Solheim - Kettle Song', 176],
  ['The Long Way Past the River Where We Used to Wait for the Last Night Bus in Winter', 254],
  ['Otis Verne - Low Tide', 209],
  ['4 AM Laundromat', 131],
  ['Kiyoshi Amano - Soft Static', 192],
  ['Harbour Lights', 205],
  ['Outro', 48],
];

/** The chapters of a mix, one after another, from titles and lengths. */
function makeChapters(songs = SONGS): DownloadChapter[] {
  let startMs = 0;
  return songs.map(([title, seconds], at) => {
    const chapter = { index: at + 1, title, startMs, endMs: startMs + seconds * 1000 };
    startMs = chapter.endMs;
    return chapter;
  });
}

function makePrompt(overrides: Partial<ChapterPrompt> = {}): ChapterPrompt {
  return {
    input: { url: 'https://youtu.be/mix', title: 'Rainy Tokyo Nights, 35 minutes of slow jazzhop' },
    chapters: makeChapters(),
    owned: [],
    canSplit: true,
    ...overrides,
  };
}

/**
 * search · ChapterSplitDialog. Asked before a long video that has chapters is
 * downloaded: one file, or separate songs with any chapter unticked. It reads
 * the open question from `useChapterSplitStore`, which each story seeds.
 */
const meta: Meta<typeof ChapterSplitDialog> = {
  title: 'search/ChapterSplitDialog',
  component: ChapterSplitDialog,
  parameters: {
    a11y: { test: 'error' },
    prompt: makePrompt(),
  },
  beforeEach: ({ parameters }) => {
    useChapterSplitStore.setState({ prompt: parameters.prompt, open: true, waiting: [] });
    return () => useChapterSplitStore.setState({ prompt: null, open: false });
  },
};

export default meta;

type Story = StoryObj<typeof ChapterSplitDialog>;

const dialog = async () => within(await screen.findByRole('dialog'));

/** Everything is ticked; unticking a chapter lowers the count on the button. */
export const Default: Story = {
  play: async () => {
    const view = await dialog();
    await expect(view.getByText('Chapter 4')).toBeInTheDocument();
    await expect(view.getByRole('button', { name: 'Save 12 songs' })).toBeEnabled();

    await userEvent.click(view.getByRole('checkbox', { name: /Outro/ }));
    await expect(view.getByRole('button', { name: 'Save 11 songs' })).toBeEnabled();
  },
};

/** With nothing ticked there are no songs to save, but one file still works. */
export const NothingTicked: Story = {
  play: async () => {
    const view = await dialog();
    await userEvent.click(view.getByRole('button', { name: 'Deselect All' }));
    await expect(view.getByRole('button', { name: 'Save 0 songs' })).toBeDisabled();
    await expect(view.getByRole('button', { name: 'Save as one file' })).toBeEnabled();
    await expect(view.getByRole('button', { name: 'Select All' })).toBeInTheDocument();
  },
};

/** Chapters the library already holds cannot be downloaded a second time. */
export const SomeOwned: Story = {
  parameters: { prompt: makePrompt({ owned: [1, 2, 8] }) },
  play: async () => {
    const view = await dialog();
    await expect(view.getByText('Otis Verne - Low Tide')).toBeInTheDocument();
    await expect(view.queryByRole('checkbox', { name: /Low Tide/ })).not.toBeInTheDocument();
    await expect(view.getAllByText('In your library')).toHaveLength(3);
    await expect(view.getByRole('button', { name: 'Save 9 songs' })).toBeEnabled();
  },
};

/** Without ffmpeg the app says why it cannot split, and offers one file. */
export const WithoutFfmpeg: Story = {
  parameters: { prompt: makePrompt({ canSplit: false }) },
  play: async () => {
    const view = await dialog();
    await expect(view.getByText(/needs ffmpeg/)).toBeInTheDocument();
    await expect(view.queryByRole('checkbox')).not.toBeInTheDocument();
    await expect(view.queryByRole('button', { name: /songs/ })).not.toBeInTheDocument();
  },
};

/** A hundred chapters scroll inside the dialog, and the buttons stay in view. */
export const HundredChapters: Story = {
  parameters: {
    prompt: makePrompt({
      chapters: makeChapters(Array.from({ length: 100 }, (_, at) => SONGS[at % SONGS.length])),
    }),
  },
  play: async () => {
    const view = await dialog();
    await waitFor(() => expect(view.getByRole('button', { name: 'Save 100 songs' })).toBeVisible());
  },
};
