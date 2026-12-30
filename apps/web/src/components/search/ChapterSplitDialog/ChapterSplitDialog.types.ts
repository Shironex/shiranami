import type { TFunction } from 'i18next';

/** One chapter in the list. */
export interface IChapterRow {
  readonly index: number;
  /** The uploader's title, or "Chapter N" when it has none. */
  readonly title: string;
  readonly length: string;
  readonly checked: boolean;
  /** The library already holds this chapter, so it has no box to tick. */
  readonly owned: boolean;
}

export interface IChapterSplitDialogView {
  readonly t: TFunction<'search'>;
  readonly open: boolean;
  /** The question, or what will happen when there is no choice. */
  readonly heading: string;
  /** Which video this question is about. */
  readonly videoUrl: string | undefined;
  /** The video's title. */
  readonly title: string;
  readonly description: string;
  /** False when songs cannot be cut here; only one file is offered then. */
  readonly canSplit: boolean;
  readonly rows: readonly IChapterRow[];
  /** "Select all", or "deselect all" once everything is ticked. */
  readonly toggleAllLabel: string;
  readonly checkedCount: number;
  /** Whether there are chapters to tick. */
  readonly canToggle: boolean;
  readonly onToggle: (index: number) => void;
  readonly onToggleAll: () => void;
  readonly onOneFile: () => void;
  readonly onSplit: () => void;
  /** Moves the focus to the dialog itself. */
  readonly onOpenAutoFocus: (event: Event) => void;
  readonly onOpenChange: (open: boolean) => void;
}
