import { Loader2, Pause, Play, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LyricsList } from '../LyricsList';
import { useLyricsTimingPane } from './LyricsTimingPane.hooks';
import type { ILyricsTimingPaneProps } from './LyricsTimingPane.types';

const LINE_BASE =
  'block w-full rounded-md px-2 py-1 text-left text-sm cursor-pointer hover:bg-accent focus-ring';

export default function LyricsTimingPane(props: ILyricsTimingPaneProps) {
  const {
    t,
    isCurrent,
    isPlaying,
    activeLine,
    offsetLabel,
    steps,
    onStep,
    onReset,
    onTogglePlay,
    onReplay,
    onLineStartsNow,
  } = useLyricsTimingPane(props);
  const { synced, plain, offsetMs, isLoading } = props.lyrics;

  if (isLoading) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground">
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        <span className="ml-2 text-xs">{t('finding')}</span>
      </div>
    );
  }

  if (!synced?.length) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-2">
        <p className="text-xs text-muted-foreground">
          {t(plain ? 'repair.notTimed' : 'repair.noLyrics')}
        </p>
        {plain && (
          <pre className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap rounded-lg border border-border/30 p-3 font-sans text-sm">
            {plain}
          </pre>
        )}
      </div>
    );
  }

  const stepButtons = steps.map(step => (
    <Button
      key={step.deltaMs}
      variant="outline"
      size="sm"
      disabled={props.isSaving}
      onClick={() => onStep(step.deltaMs)}
      aria-label={step.label}
      className="h-7 px-1 tabular-nums"
    >
      <span className="[@media(max-height:28rem)]:hidden">{step.label}</span>
      <span aria-hidden="true" className="hidden [@media(max-height:28rem)]:inline">
        {step.shortLabel}
      </span>
    </Button>
  ));

  return (
    <div className="flex min-h-72 flex-1 flex-col gap-2 [@media(max-height:28rem)]:min-h-56 [@media(max-height:28rem)]:gap-1">
      <div className="flex items-center justify-between gap-2">
        <p aria-live="polite" className="text-sm font-medium tabular-nums">
          {offsetLabel}
        </p>
        <Button
          variant="ghost"
          size="sm"
          disabled={props.isSaving || offsetMs === 0}
          onClick={onReset}
        >
          {t('repair.reset')}
        </Button>
      </div>
      <div className="grid shrink-0 grid-cols-2 gap-1.5 min-[30rem]:grid-cols-4 [@media(max-height:28rem)]:grid-cols-4">
        {stepButtons}
      </div>

      <div className="flex items-center justify-between gap-2">
        <p id="lyrics-line-hint" className="text-xs text-muted-foreground">
          {t(isCurrent ? 'repair.lineHint' : 'repair.playToSync')}
        </p>
        {isCurrent && (
          <div className="flex shrink-0 gap-1">
            <Button variant="ghost" size="sm" onClick={onReplay}>
              <RotateCcw aria-hidden="true" />
              {t('repair.replay')}
            </Button>
            <Button variant="ghost" size="sm" onClick={onTogglePlay}>
              {isPlaying ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
              {t(isPlaying ? 'repair.pause' : 'repair.play')}
            </Button>
          </div>
        )}
      </div>

      <fieldset
        disabled={!isCurrent || props.isSaving}
        aria-describedby="lyrics-line-hint"
        className="flex min-h-24 min-w-0 flex-1 flex-col rounded-lg border border-border/30 disabled:opacity-60"
      >
        <LyricsList
          lines={synced}
          activeIndex={activeLine}
          onLineClick={onLineStartsNow}
          scrollsOwnBoxOnly
          containerClassName="p-1"
          baseClassName={LINE_BASE}
          activeClassName="bg-accent font-semibold text-foreground"
          pastClassName="text-muted-foreground"
          idleClassName="text-foreground"
        />
      </fieldset>
    </div>
  );
}
