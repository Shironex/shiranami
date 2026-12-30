import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDuration } from '@shiranami/shared';
import {
  useLyricsSearchQuery,
  useSetLyricsContentMutation,
  type LyricsCandidate,
} from '@/hooks/queries/useLyricsRepair';
import { isSameWords, previewLines, sortCandidates } from '@/lib/lyricsSearch';
import type { ILyricsSearchPaneProps, ILyricsSearchPaneView } from './LyricsSearchPane.types';

export function useLyricsSearchPane({
  track,
  lyrics,
  onPicked,
}: ILyricsSearchPaneProps): ILyricsSearchPaneView {
  const { t } = useTranslation('lyrics');
  // Null until edited, so the cleaned prefill can arrive after first paint.
  const [editedTitle, setTitle] = useState<string | null>(null);
  const [editedArtist, setArtist] = useState<string | null>(null);
  const [terms, setTerms] = useState<{ title: string; artist: string } | null>(null);
  const title = editedTitle ?? (lyrics.searchTitle || track.title);
  const artist = editedArtist ?? lyrics.searchArtist ?? track.artist;

  const { choice, synced, plain } = lyrics;
  const search = useLyricsSearchQuery(terms);
  const content = useSetLyricsContentMutation(track.id);

  const results = useMemo(() => {
    if (!search.data) return null;
    return sortCandidates(search.data, track.duration).map(candidate => {
      const { durationSeconds: length, album } = candidate;
      let comparison: string | null = null;
      if (length !== null && track.duration > 0) {
        const difference = Math.round(length - track.duration);
        comparison =
          difference === 0
            ? t('repair.sameLength')
            : t(difference > 0 ? 'repair.longer' : 'repair.shorter', {
                seconds: Math.abs(difference),
              });
      }
      return {
        candidate,
        heading: [candidate.title, candidate.artist].filter(Boolean).join(' · '),
        actionLabel: t('repair.use', { title: candidate.title, artist: candidate.artist }),
        details: [length === null ? null : formatDuration(length), comparison, album]
          .filter(Boolean)
          .join(' · '),
        kind: t(candidate.syncedLrc ? 'repair.synced' : 'repair.plain'),
        inUse: choice === 'picked' && isSameWords(candidate, { synced, plain }),
        preview: previewLines(candidate),
      };
    });
  }, [search.data, track.duration, choice, synced, plain, t]);

  const onSubmit = () => {
    const next = { title: title.trim(), artist: artist.trim() };
    if (!next.title) return;
    // The same words again is a retry, not a new query.
    if (terms?.title === next.title && terms.artist === next.artist) void search.refetch();
    else setTerms(next);
  };

  const onPick = (candidate: LyricsCandidate) => {
    content.mutate(
      { choice: 'picked', syncedLrc: candidate.syncedLrc, plain: candidate.plain },
      { onSuccess: onPicked }
    );
  };

  return {
    t,
    title,
    artist,
    canSearch: title.trim().length > 0,
    isSearching: search.isFetching,
    isError: search.isError,
    results,
    isSaving: content.isPending,
    onTitleChange: setTitle,
    onArtistChange: setArtist,
    onSubmit,
    onPick,
  };
}
