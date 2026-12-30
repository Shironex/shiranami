import { Check, Loader2, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useLyricsSearchPane } from './LyricsSearchPane.hooks';
import type { ILyricsSearchPaneProps } from './LyricsSearchPane.types';

export default function LyricsSearchPane(props: ILyricsSearchPaneProps) {
  const {
    t,
    title,
    artist,
    canSearch,
    isSearching,
    isError,
    results,
    isSaving,
    onTitleChange,
    onArtistChange,
    onSubmit,
    onPick,
  } = useLyricsSearchPane(props);

  const rows = results?.map(result => (
    <li key={result.candidate.id}>
      <button
        type="button"
        disabled={isSaving}
        onClick={() => onPick(result.candidate)}
        aria-label={result.actionLabel}
        aria-describedby={[
          `lyrics-result-kind-${result.candidate.id}`,
          result.inUse && `lyrics-result-used-${result.candidate.id}`,
          `lyrics-result-${result.candidate.id}`,
        ]
          .filter(Boolean)
          .join(' ')}
        aria-current={result.inUse || undefined}
        className="focus-ring block w-full rounded-lg px-2 py-2 text-left hover:bg-accent disabled:opacity-50"
      >
        <span className="flex items-baseline justify-between gap-2">
          <span className="min-w-0 truncate text-sm font-medium" title={result.heading}>
            {result.heading}
          </span>
          <span
            id={`lyrics-result-kind-${result.candidate.id}`}
            className="shrink-0 text-xs text-muted-foreground"
          >
            {result.kind}
          </span>
        </span>
        {result.inUse && (
          <span
            id={`lyrics-result-used-${result.candidate.id}`}
            className="flex items-center gap-1 text-xs font-medium text-primary"
          >
            <Check className="size-3" aria-hidden="true" />
            {t('repair.inUse')}
          </span>
        )}
        <span id={`lyrics-result-${result.candidate.id}`} className="block">
          <span
            className="block truncate text-xs tabular-nums text-muted-foreground"
            title={result.details}
          >
            {result.details}
          </span>
          <span className="mt-1 line-clamp-2 whitespace-pre-line text-xs text-muted-foreground">
            {result.preview}
          </span>
        </span>
      </button>
    </li>
  ));

  return (
    <div className="flex min-h-72 flex-1 flex-col gap-2">
      <form
        className="flex shrink-0 flex-wrap items-end gap-2"
        onSubmit={event => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <label className="min-w-32 flex-1 space-y-1">
          <span className="text-xs font-medium text-muted-foreground">{t('repair.title')}</span>
          <Input value={title} maxLength={200} onChange={e => onTitleChange(e.target.value)} />
        </label>
        <label className="min-w-28 flex-1 space-y-1">
          <span className="text-xs font-medium text-muted-foreground">{t('repair.artist')}</span>
          <Input value={artist} maxLength={200} onChange={e => onArtistChange(e.target.value)} />
        </label>
        <Button type="submit" disabled={!canSearch} aria-busy={isSearching}>
          {isSearching ? (
            <Loader2 className="animate-spin" aria-hidden="true" />
          ) : (
            <Search aria-hidden="true" />
          )}
          {t('repair.submit')}
        </Button>
      </form>

      <div className="min-h-0 flex-1 overflow-y-auto" aria-busy={isSearching}>
        {isSearching ? (
          <p role="status" className="py-4 text-center text-xs text-muted-foreground">
            {t('repair.searching')}
          </p>
        ) : isError ? (
          <p role="alert" className="py-4 text-center text-xs text-destructive">
            {t('repair.searchFailed')}
          </p>
        ) : results === null ? (
          <p className="py-4 text-center text-xs text-muted-foreground">{t('repair.searchHint')}</p>
        ) : results.length === 0 ? (
          <p role="status" className="py-4 text-center text-xs text-muted-foreground">
            {t('repair.noResults')}
          </p>
        ) : (
          <ul aria-label={t('repair.results')} className="divide-y divide-border/30">
            {rows}
          </ul>
        )}
      </div>
    </div>
  );
}
