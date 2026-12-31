import { lazy, Suspense } from 'react';
import { Gauge } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import { IconButton } from '@/components/ui/icon-button';
import { useSpeedControl } from './SpeedControl.hooks';
import type { ISpeedControlProps } from './SpeedControl.types';

// Lazy so only the button is part of the eager player bundle.
const SpeedPanel = lazy(() => import('./SpeedPanel/SpeedPanel'));

/**
 * Playback speed and reverb: a player button that opens the presets and two
 * sliders. While the speed is changed the button reads it out instead of the
 * icon, which is the player's sign that songs do not sound as recorded.
 */
export default function SpeedControl(props: ISpeedControlProps) {
  const { side, label, title, active, speedLabel } = useSpeedControl(props);

  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <IconButton
              className={cn(
                active && 'text-primary bg-primary/10 hover:bg-primary/15 hover:text-primary'
              )}
              aria-label={label}
            >
              {speedLabel ? (
                <span className="text-[10px] font-semibold tabular-nums tracking-tighter">
                  {speedLabel}
                </span>
              ) : (
                <Gauge />
              )}
            </IconButton>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side={side}>{label}</TooltipContent>
      </Tooltip>

      <PopoverContent
        side={side}
        align="center"
        collisionPadding={8}
        className="w-[280px]"
        aria-label={title}
      >
        {/* Holds the panel's height while its chunk loads, so nothing jumps. */}
        <Suspense fallback={<div className="h-[120px]" />}>
          <SpeedPanel />
        </Suspense>
      </PopoverContent>
    </Popover>
  );
}
