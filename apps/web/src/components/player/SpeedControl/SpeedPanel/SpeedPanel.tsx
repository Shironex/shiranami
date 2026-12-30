import { cn } from '@/lib/utils';
import { Slider } from '@/components/ui/slider';
import { useSpeedPanel } from './SpeedPanel.hooks';

/** The speed popover's content: four presets, then speed and reverb sliders. */
export default function SpeedPanel() {
  const { presetsLabel, presets, rows, streamNote, onSelectPreset } = useSpeedPanel();

  const presetChips = presets.map(preset => (
    <button
      key={preset.id}
      type="button"
      onClick={() => onSelectPreset(preset.id)}
      aria-pressed={preset.selected}
      className={cn(
        'focus-ring rounded-lg px-1 py-1.5 text-xs whitespace-nowrap transition-colors',
        preset.selected
          ? 'bg-primary/15 text-primary'
          : 'bg-foreground/[0.04] text-muted-foreground hover:bg-accent/50 hover:text-foreground'
      )}
    >
      {preset.label}
    </button>
  ));

  const sliderRows = rows.map(row => (
    <div key={row.id} className="flex items-center gap-3">
      <span className="w-14 shrink-0 text-xs text-foreground/90">{row.label}</span>
      <div className="relative flex-1">
        {row.centered && (
          <span
            aria-hidden
            className="pointer-events-none absolute left-1/2 top-1/2 h-2.5 w-px -translate-x-1/2 -translate-y-1/2 bg-foreground/25"
          />
        )}
        <Slider
          min={row.min}
          max={row.max}
          step={row.step}
          value={[row.value]}
          onValueChange={([value]) => row.onChange(value)}
          onPointerUp={row.onRelease}
          aria-label={row.label}
          aria-valuetext={row.valueLabel}
          className="h-6 py-0"
        />
      </div>
      <span className="w-10 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">
        {row.valueLabel}
      </span>
    </div>
  ));

  return (
    <div className="space-y-2.5">
      <div role="group" aria-label={presetsLabel} className="grid grid-cols-2 gap-1.5">
        {presetChips}
      </div>
      <div>{sliderRows}</div>
      {streamNote && <p className="text-[11px] leading-snug text-muted-foreground">{streamNote}</p>}
    </div>
  );
}
