import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDuration } from '@shiranami/shared';
import { useChapterSplitStore, type ChapterPrompt } from '@/stores/useChapterSplitStore';
import type { IChapterSplitDialogView } from './ChapterSplitDialog.types';

/** The chapters the user unticked, and the question they belong to. */
interface IUnticked {
  readonly prompt: ChapterPrompt | null;
  readonly indexes: ReadonlySet<number>;
}

const NOTHING_UNTICKED: IUnticked = { prompt: null, indexes: new Set() };

export function useChapterSplitDialog(): IChapterSplitDialogView {
  const { t } = useTranslation('search');
  const { prompt, open, answer, dismiss } = useChapterSplitStore();
  const [unticked, setUnticked] = useState(NOTHING_UNTICKED);

  const chapters = prompt?.chapters ?? [];
  const owned = new Set(prompt?.owned);
  // A new question starts with everything ticked, whatever the last one held.
  const off = unticked.prompt === prompt ? unticked.indexes : NOTHING_UNTICKED.indexes;
  const available = chapters.filter(chapter => !owned.has(chapter.index));
  const checked = available.filter(chapter => !off.has(chapter.index));
  const allChecked = checked.length === available.length;

  return {
    t,
    open,
    heading: t(prompt?.canSplit ? 'chapters.title' : 'chapters.oneFile'),
    videoUrl: prompt?.input.url,
    title: prompt?.input.title ?? '',
    description: t(prompt?.canSplit ? 'chapters.description' : 'chapters.needsFfmpeg', {
      count: chapters.length,
    }),
    canSplit: prompt?.canSplit ?? false,
    rows: chapters.map(({ index, title, startMs, endMs }) => ({
      index,
      title: title.trim() || t('chapters.untitled', { index }),
      length: formatDuration((endMs - startMs) / 1000),
      owned: owned.has(index),
      checked: !owned.has(index) && !off.has(index),
    })),
    toggleAllLabel: t(allChecked ? 'folders.deselectAll' : 'folders.selectAll', { ns: 'settings' }),
    checkedCount: checked.length,
    canToggle: prompt?.canSplit === true && available.length > 0,
    onToggle: index => {
      const indexes = new Set(off);
      if (!indexes.delete(index)) indexes.add(index);
      setUnticked({ prompt, indexes });
    },
    onToggleAll: () => {
      const indexes = allChecked ? available.map(chapter => chapter.index) : [];
      setUnticked({ prompt, indexes: new Set(indexes) });
    },
    onOneFile: () => answer(),
    onSplit: () => answer(checked),
    onOpenAutoFocus: event => {
      event.preventDefault();
      (event.currentTarget as HTMLElement).focus();
    },
    onOpenChange: next => {
      if (!next) dismiss();
    },
  };
}
