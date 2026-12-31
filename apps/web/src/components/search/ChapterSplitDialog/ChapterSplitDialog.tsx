import { Check, ListMusic } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { useChapterSplitDialog } from './ChapterSplitDialog.hooks';

/**
 * Asked before a long video with chapters is downloaded: one file, or separate
 * songs. Mounted once at the app root and driven by `useChapterSplitStore`.
 */
export default function ChapterSplitDialog() {
  const s = useChapterSplitDialog();

  const rows = s.rows.map(row => {
    // Only a row with a box is a label: there is nothing else to press.
    const Row = row.owned ? 'div' : 'label';
    return (
      <li key={row.index}>
        <Row
          className={cn(
            'flex items-center gap-3 rounded-lg px-2 py-2 transition-colors',
            !row.owned && 'cursor-pointer hover:bg-accent/50'
          )}
        >
          {row.owned ? (
            <Check className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          ) : (
            <Checkbox
              checked={row.checked}
              onCheckedChange={() => s.onToggle(row.index)}
              className="border-muted-foreground/70"
            />
          )}
          <span
            className={cn(
              'min-w-0 flex-1 truncate text-sm',
              row.checked ? 'text-foreground' : 'text-muted-foreground'
            )}
            title={row.title}
          >
            {row.title}
          </span>
          {row.owned && (
            <span className="shrink-0 text-xs text-muted-foreground">{s.t('addedToLibrary')}</span>
          )}
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{row.length}</span>
        </Row>
      </li>
    );
  });

  return (
    <Dialog open={s.open} onOpenChange={s.onOpenChange}>
      <DialogContent
        // A new question is a new dialog: it takes the focus, and a screen
        // reader announces it.
        key={s.videoUrl}
        className="max-w-md focus:outline-none"
        // It opens a few seconds after the click, when the user may be typing
        // again, so no button takes the focus and a stray Enter picks nothing.
        onOpenAutoFocus={s.onOpenAutoFocus}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ListMusic className="h-5 w-5 shrink-0" />
            {s.heading}
          </DialogTitle>
          <DialogDescription>{s.description}</DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-2">
          <div className="flex items-center gap-3">
            <p className="min-w-0 flex-1 truncate text-sm font-medium" title={s.title}>
              {s.title}
            </p>
            {s.canToggle && (
              <button
                type="button"
                onClick={s.onToggleAll}
                className="focus-ring shrink-0 rounded-sm text-xs text-primary transition-colors hover:text-primary/80"
              >
                {s.toggleAllLabel}
              </button>
            )}
          </div>
          {s.canSplit && (
            <ul className="-mx-2 max-h-[300px] overflow-y-auto border-y border-border/40 py-1 scrollbar-thin">
              {rows}
            </ul>
          )}
        </div>

        <DialogFooter>
          <Button variant={s.canSplit ? 'secondary' : 'default'} onClick={s.onOneFile}>
            {s.t('chapters.oneFile')}
          </Button>
          {s.canSplit && (
            <Button onClick={s.onSplit} disabled={s.checkedCount === 0}>
              {s.t('chapters.save', { count: s.checkedCount })}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
