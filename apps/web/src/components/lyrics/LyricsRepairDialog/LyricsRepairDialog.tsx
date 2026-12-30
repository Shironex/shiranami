import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { LyricsSearchPane } from '../LyricsSearchPane';
import { LyricsTimingPane } from '../LyricsTimingPane';
import { useLyricsRepairDialog } from './LyricsRepairDialog.hooks';

const VIEWS = ['timing', 'search'] as const;

export default function LyricsRepairDialog() {
  const {
    t,
    track,
    lyrics,
    view,
    statusLabel,
    isSaving,
    viewsRef,
    onViewChange,
    onPick,
    onBackToAuto,
    onSetNone,
    onClose,
  } = useLyricsRepairDialog();

  if (!track) return null;

  const viewButtons = VIEWS.map(option => (
    <Button
      key={option}
      type="button"
      size="sm"
      variant={view === option ? 'secondary' : 'ghost'}
      aria-pressed={view === option}
      onClick={() => onViewChange(option)}
      className="h-7 flex-1"
    >
      {t(`repair.${option}`)}
    </Button>
  ));

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className="flex h-[36rem] max-h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] max-w-md flex-col gap-3 p-5">
        <DialogHeader className="min-w-0 pr-6 text-left">
          <DialogTitle>{t('repair.fix')}</DialogTitle>
          <DialogDescription className="truncate [@media(max-height:28rem)]:sr-only">
            {track.title} · {track.artist}
          </DialogDescription>
        </DialogHeader>

        <div
          ref={viewsRef}
          role="group"
          aria-label={t('repair.views')}
          className="flex shrink-0 gap-1 rounded-xl border border-border/30 p-1"
        >
          {viewButtons}
        </div>

        {/* Scrolls as one in a short window, such as the mini player's. */}
        <div className="-mx-1 flex min-h-0 flex-1 flex-col overflow-y-auto px-1">
          {view === 'timing' ? (
            <LyricsTimingPane track={track} lyrics={lyrics} isSaving={isSaving} />
          ) : (
            <LyricsSearchPane track={track} lyrics={lyrics} isSaving={isSaving} onPick={onPick} />
          )}
        </div>

        <div className="-mx-5 -mb-5 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border/50 px-5 py-3 [@media(max-height:28rem)]:py-2">
          <p
            role="status"
            className="text-xs text-muted-foreground [@media(max-height:28rem)]:sr-only"
          >
            {statusLabel}
          </p>
          <div className="ml-auto flex flex-wrap gap-2">
            {lyrics.choice !== 'auto' && (
              <Button variant="outline" size="sm" disabled={isSaving} onClick={onBackToAuto}>
                {t('repair.backToAuto')}
              </Button>
            )}
            {lyrics.choice !== 'none' && (
              <Button variant="ghost" size="sm" disabled={isSaving} onClick={onSetNone}>
                {t('repair.setNone')}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
