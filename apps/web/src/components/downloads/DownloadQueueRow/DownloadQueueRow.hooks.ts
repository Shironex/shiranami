import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import type { DownloadStatus } from '@/components/shared/DownloadProgressButton';
import type { DownloadQueueStatus } from '@shiranami/contracts';
import type { IDownloadQueueRowProps, IDownloadQueueRowView } from './DownloadQueueRow.types';

/** Map the queue lifecycle status onto the shared download-button status. */
function toDownloadStatus(status: DownloadQueueStatus): DownloadStatus {
  switch (status) {
    case 'queued':
      return 'queued';
    case 'active':
      return 'downloading';
    case 'converting':
      return 'converting';
    case 'done':
      return 'done';
    case 'canceled':
      return 'canceled';
    case 'error':
      return 'error';
  }
}

export function useDownloadQueueRow({
  item,
  onRetry,
}: IDownloadQueueRowProps): IDownloadQueueRowView {
  const { t } = useTranslation('downloads');
  // Fall back to the Music icon if the thumbnail URL is broken/unreachable.
  const [thumbnailFailed, setThumbnailFailed] = useState(false);

  const isActive = item.status === 'active' || item.status === 'converting';
  const isCancellable = isActive || item.status === 'queued';
  const isRetryable = item.status === 'error' && onRetry !== undefined;
  const songs = item.chapters?.length;
  const { unimported } = item;
  const statusLabel = unimported
    ? t('status.unimported', { count: unimported })
    : t(songs && item.status === 'converting' ? 'status.splitting' : `status.${item.status}`);

  const statusClass = cn(
    item.status === 'done' && (unimported ? 'text-warning' : 'text-success/80'),
    item.status === 'error' && 'text-destructive/80',
    item.status === 'canceled' && 'text-muted-foreground/60',
    isActive && 'text-primary/70',
    item.status === 'queued' && 'text-muted-foreground/60'
  );

  const showThumbnail = Boolean(item.thumbnail) && !thumbnailFailed;
  const errorSuffix = item.status === 'error' && item.error ? `: ${item.error}` : '';

  return {
    showThumbnail,
    onThumbnailError: () => setThumbnailFailed(true),
    downloadStatus: toDownloadStatus(item.status),
    statusLabel,
    statusClass,
    songsSuffix:
      songs && !errorSuffix && !unimported
        ? ` · ${t('songs', { ns: 'search', count: songs })}`
        : '',
    errorSuffix,
    buttonTitle: item.status === 'error' ? item.error : undefined,
    isActive,
    isCancellable: isCancellable || Boolean(unimported),
    isRetryable,
    cancelTitle: t(unimported ? 'action.remove' : 'action.cancel'),
    cancelAriaLabel: t(unimported ? 'a11y.remove' : 'a11y.cancelDownload', { title: item.title }),
    retryTitle: t('action.retry'),
    retryAriaLabel: t('a11y.retryDownload', { title: item.title }),
    progressAriaLabel: t('a11y.progress', { title: item.title }),
  };
}
