import { TextSearch } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useFixLyricsButton } from './FixLyricsButton.hooks';
import type { IFixLyricsButtonProps } from './FixLyricsButton.types';

/** The quiet way into lyrics repair, wherever lyrics are shown. */
export default function FixLyricsButton(props: IFixLyricsButtonProps) {
  const { variant = 'icon', className } = props;
  const { track, label, hint, onOpen } = useFixLyricsButton(props);

  if (!track) return null;

  if (variant === 'empty') {
    return (
      <div className={cn('flex flex-col items-center gap-2 px-4 text-center', className)}>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
        <Button variant="outline" size="sm" onClick={onOpen} className="h-7 rounded-xl px-3">
          <TextSearch className="size-3.5" aria-hidden="true" />
          {label}
        </Button>
      </div>
    );
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <IconButton
          onClick={onOpen}
          aria-label={label}
          aria-haspopup="dialog"
          className={cn('text-muted-foreground/60 hover:text-foreground', className)}
        >
          <TextSearch />
        </IconButton>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}
