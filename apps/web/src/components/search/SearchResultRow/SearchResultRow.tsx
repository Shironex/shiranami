import { Loader2, Music, Play, Pause, X } from 'lucide-react';
import { motion } from 'motion/react';
import { cn } from '@/lib/utils';
import { STAGGER_ITEM } from '@/lib/motion';
import { DownloadProgressButton } from '@/components/shared/DownloadProgressButton';
import { DownloadProgressBar } from '@/components/shared/DownloadProgressBar';
import { useSearchResultRow } from './SearchResultRow.hooks';
import type { ISearchResultRowProps } from './SearchResultRow.types';

export default function SearchResultRow(props: ISearchResultRowProps) {
  const { result, downloadState } = props;
  const {
    isChecking,
    isDownloading,
    isDone,
    isError,
    isPreviewActive,
    isPreviewLoading,
    showThumbnail,
    previewLabel,
    downloadingLabel,
    addedLabel,
    errorLabel,
    downloadAriaLabel,
    downloadTitle,
    showViewCount,
    viewCountLabel,
    durationLabel,
    progressAriaLabel,
    downloadStatus,
    cancelTitle,
    cancelAriaLabel,
    downloadButtonClassName,
    onPreviewClick,
    onDownloadClick,
    onCancelCheckClick,
  } = useSearchResultRow(props);

  return (
    <motion.div
      variants={STAGGER_ITEM}
      className={cn(
        'group flex items-center gap-3 px-3 py-2.5 rounded-xl transition-colors relative overflow-hidden',
        isChecking || isDownloading
          ? 'bg-primary/[0.04]'
          : isDone
            ? 'border border-success/15'
            : 'hover:bg-accent/50'
      )}
    >
      <button
        onClick={onPreviewClick}
        className="focus-ring w-11 h-11 rounded-lg overflow-hidden bg-muted shrink-0 relative z-10 group/thumb"
        title={previewLabel}
        aria-label={previewLabel}
      >
        {showThumbnail ? (
          <img
            src={result.thumbnail}
            alt={result.title}
            className="w-full h-full object-cover"
            loading="lazy"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center">
            <Music className="w-4 h-4 text-muted-foreground/40" />
          </div>
        )}
        <div
          className={cn(
            'absolute inset-0 bg-black/50 flex items-center justify-center transition-opacity',
            isPreviewActive ? 'opacity-100' : 'opacity-0 group-hover/thumb:opacity-100'
          )}
        >
          {isPreviewLoading ? (
            <Loader2 className="w-4 h-4 text-white animate-spin" />
          ) : isPreviewActive ? (
            <Pause className="w-4 h-4 text-white" />
          ) : (
            <Play className="w-4 h-4 text-white" />
          )}
        </div>
      </button>

      <div className="flex-1 min-w-0 relative z-10">
        <p className="text-sm font-medium text-foreground truncate">{result.title}</p>
        {isChecking || isDownloading ? (
          <p className="text-xs text-primary/70 truncate mt-0.5">{downloadingLabel}</p>
        ) : isDone ? (
          <p className="text-xs text-success/80 truncate mt-0.5">{addedLabel}</p>
        ) : isError ? (
          <p className="text-xs text-destructive/80 truncate mt-0.5">{errorLabel}</p>
        ) : (
          <p className="text-xs text-muted-foreground truncate mt-0.5">
            {result.uploader}
            {showViewCount && <span className="text-muted-foreground/50">{viewCountLabel}</span>}
          </p>
        )}
      </div>

      <span className="text-xs text-muted-foreground/60 tabular-nums shrink-0 relative z-10">
        {durationLabel}
      </span>

      <div className="shrink-0 relative z-10 flex items-center gap-1">
        <DownloadProgressButton
          status={downloadStatus}
          ariaLabel={downloadAriaLabel}
          title={downloadTitle}
          onDownload={onDownloadClick}
          className={downloadButtonClassName}
        />
        {isChecking && (
          <button
            type="button"
            onClick={onCancelCheckClick}
            className="w-8 h-8 shrink-0 flex items-center justify-center rounded-lg border border-border/20 text-muted-foreground/60 transition-colors hover:border-destructive/40 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            title={cancelTitle}
            aria-label={cancelAriaLabel}
          >
            <X className="size-4" />
          </button>
        )}
      </div>

      {isDownloading && (
        <DownloadProgressBar
          progress={downloadState.progress}
          className="rounded-b-xl"
          ariaLabel={progressAriaLabel}
        />
      )}
    </motion.div>
  );
}
