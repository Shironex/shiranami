import { useState, useCallback, useRef } from 'react';
import { IS_ELECTRON } from '@/lib/platform';
import { useAudioPreview } from '@/hooks/useAudioPreview';
import { useChapterSplitStore } from '@/stores/useChapterSplitStore';
import { useDownloadQueueStore } from '@/stores/useDownloadQueueStore';
import i18n from '@/lib/i18n';
import { translateYtDlpError } from '@/lib/ytdlpErrors';
import type { SearchResult } from '@/types/electron';
import type { DownloadQueueStatus } from '@shiranami/contracts';

interface DownloadState {
  progress: number;
  status: 'idle' | 'checking' | 'downloading' | 'converting' | 'done' | 'error';
  error?: string;
  filePath?: string;
}

export type { DownloadState };

/** Map the main-queue lifecycle status onto the search row's UI status. */
function mapQueueStatus(status: DownloadQueueStatus): DownloadState['status'] {
  switch (status) {
    case 'queued':
    case 'active':
      return 'downloading';
    case 'converting':
      return 'converting';
    case 'done':
      return 'done';
    case 'error':
      return 'error';
    case 'canceled':
      return 'idle';
  }
}

export function useSearch() {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  // Typed signal for "a completed search returned zero results", kept separate
  // from `searchError` (which is reserved for genuine failures). This avoids
  // encoding the empty case as a translated string the consumer must match.
  const [noResults, setNoResults] = useState(false);
  // Synchronous in-flight set keyed by URL so a fast double-trigger enqueues once.
  const downloadInFlightRef = useRef<Set<string>>(new Set());

  // Subscribe to the queue store so rows re-render as their items advance.
  const byUrl = useDownloadQueueStore(s => s.byUrl);

  const { checking, startDownload, cancelCheck } = useChapterSplitStore();

  const { previewLoadingId, isPreviewPlaying, handlePreview } = useAudioPreview(
    i18n.t('previewAlbum', { ns: 'search' })
  );

  const handleSearch = useCallback(async () => {
    const trimmed = query.trim();
    if (!trimmed || !IS_ELECTRON) return;

    setIsSearching(true);
    setSearchError(null);
    setNoResults(false);
    setResults([]);

    try {
      const searchResults = await window.electronAPI.downloader.search(trimmed);
      setResults(searchResults);
      setNoResults(searchResults.length === 0);
    } catch (err) {
      const msg = err instanceof Error ? err.message : i18n.t('searchFailed', { ns: 'toast' });
      setSearchError(msg);
    } finally {
      setIsSearching(false);
    }
  }, [query]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') {
        handleSearch();
      }
    },
    [handleSearch]
  );

  const handleDownload = useCallback(
    (result: SearchResult) => {
      if (!IS_ELECTRON) return;
      const url = result.webpage_url || result.url;
      // Guard against a duplicate enqueue from a rapid double-trigger.
      if (downloadInFlightRef.current.has(url)) return;
      downloadInFlightRef.current.add(url);

      void startDownload(
        {
          url,
          youtubeId: result.id,
          title: result.title,
          thumbnail: result.thumbnail,
        },
        result.duration
      ).finally(() => {
        downloadInFlightRef.current.delete(url);
      });
      // Import + success/dup toast happen in the central queue importer.
    },
    [startDownload]
  );

  const getDownloadState = useCallback(
    (result: SearchResult): DownloadState => {
      const url = result.webpage_url || result.url;
      if (checking.has(url)) return { progress: 0, status: 'checking' };
      const item = byUrl.get(url);
      if (!item) return { progress: 0, status: 'idle' };
      return {
        progress: item.progress,
        status: mapQueueStatus(item.status),
        error: item.error ? translateYtDlpError(item.error) : undefined,
        filePath: item.filePath,
      };
    },
    [byUrl, checking]
  );

  const handleCancelCheck = useCallback(
    (result: SearchResult) => cancelCheck(result.webpage_url || result.url),
    [cancelCheck]
  );

  return {
    query,
    setQuery,
    results,
    isSearching,
    searchError,
    noResults,
    handleSearch,
    handleKeyDown,
    handleDownload,
    handleCancelCheck,
    getDownloadState,
    previewLoadingId,
    isPreviewPlaying,
    handlePreview,
  };
}
