import { create } from 'zustand';
import { toast } from 'sonner';
import type { ChapterLookup, DownloadChapter, EnqueueDownloadInput } from '@shiranami/contracts';
import i18n from '@/lib/i18n';
import { logger } from '@/lib/logger';

/** Only videos longer than this, or of unknown length, are asked for chapters. */
const CHAPTER_CHECK_MIN_SECONDS = 10 * 60;

/**
 * How long one question is gone before the next one comes up. Longer than the
 * dialog takes to close and than a double click, so a second click or Enter
 * meant for one video never answers for another.
 */
const NEXT_QUESTION_AFTER_MS = 400;

/** A long video waiting for the user to choose one file or separate songs. */
export interface ChapterPrompt extends ChapterLookup {
  readonly input: EnqueueDownloadInput;
}

interface ChapterSplitState {
  /** Chapter look-ups in flight: video URL to look-up id. */
  checking: ReadonlyMap<string, string>;
  /** The question on screen. Kept after the answer so the dialog can fade out. */
  prompt: ChapterPrompt | null;
  open: boolean;
  /** Questions that came up while another one was open. */
  waiting: ChapterPrompt[];
}

interface ChapterSplitActions {
  /**
   * Download a video the user picked, asking about its chapters first when it
   * is long. Settles once the download is queued, asked about, or cancelled.
   */
  startDownload: (input: EnqueueDownloadInput, durationSeconds: number) => Promise<void>;
  cancelCheck: (url: string) => void;
  /** Download as one file, or as these chapters. */
  answer: (chapters?: DownloadChapter[]) => void;
  /** Close the question without downloading anything. */
  dismiss: () => void;
}

async function enqueue(input: EnqueueDownloadInput): Promise<void> {
  try {
    await window.electronAPI.downloader.enqueueDownload(input);
  } catch (err) {
    logger.error('[downloads] failed to enqueue', err);
    toast.error(i18n.t('failedQueueDownload', { ns: 'toast' }));
  }
}

export const useChapterSplitStore = create<ChapterSplitState & ChapterSplitActions>((set, get) => {
  const without = (url: string) => {
    const checking = new Map(get().checking);
    checking.delete(url);
    return checking;
  };

  return {
    checking: new Map(),
    prompt: null,
    open: false,
    waiting: [],

    startDownload: async (input, durationSeconds) => {
      const { url, youtubeId } = input;
      if (get().checking.has(url)) return;
      if (durationSeconds > 0 && durationSeconds <= CHAPTER_CHECK_MIN_SECONDS) {
        return enqueue(input);
      }

      const lookup = crypto.randomUUID();
      set({ checking: new Map(get().checking).set(url, lookup) });
      const found = await window.electronAPI.downloader
        .findChapters(lookup, url, youtubeId)
        .catch((err: unknown) => {
          logger.warn('[downloads] chapter look-up failed, saving one file', err);
          return null;
        });
      if (get().checking.get(url) !== lookup) return;
      set({ checking: without(url) });

      if (!found?.chapters.length) return enqueue(input);
      const prompt = { ...found, input };
      const { open, waiting } = get();
      if (open || waiting.length) set({ waiting: [...waiting, prompt] });
      else set({ prompt, open: true });
    },

    cancelCheck: url => {
      const lookup = get().checking.get(url);
      if (!lookup) return;
      set({ checking: without(url) });
      window.electronAPI.downloader
        .cancelFindChapters(lookup)
        .catch((err: unknown) => logger.warn('[downloads] could not stop a chapter look-up', err));
    },

    answer: chapters => {
      const { open, prompt, dismiss } = get();
      if (!open || !prompt) return;
      dismiss();
      void enqueue(chapters ? { ...prompt.input, chapters } : prompt.input);
    },

    dismiss: () => {
      if (!get().open) return;
      set({ open: false });
      if (!get().waiting.length) return;
      setTimeout(() => {
        const [prompt, ...waiting] = get().waiting;
        set({ prompt, open: true, waiting });
      }, NEXT_QUESTION_AFTER_MS);
    },
  };
});
