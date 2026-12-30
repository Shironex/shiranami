import type { LyricsCandidate } from '@shiranami/contracts';

/** A length this close is taken to be the same recording. */
const SAME_LENGTH_SECONDS = 3;
const PREVIEW_LINES = 2;

/**
 * Likeliest first: results of this song's length, then timed ones. The
 * directory's own order holds within each group.
 */
export function sortCandidates(
  candidates: readonly LyricsCandidate[],
  durationSeconds: number
): LyricsCandidate[] {
  const rank = ({ durationSeconds: length, syncedLrc }: LyricsCandidate) => {
    const fits = length !== null && Math.abs(length - durationSeconds) <= SAME_LENGTH_SECONDS;
    return (fits ? 0 : 2) + (syncedLrc ? 0 : 1);
  };
  return [...candidates].sort((a, b) => rank(a) - rank(b));
}

/** The sung lines of a lyrics text, without timestamps or blank lines. */
function sungLines(text: string): string[] {
  return text
    .split('\n')
    .map(line => line.replace(/^\s*(\[[^\]]*\])+/, '').trim())
    .filter(Boolean);
}

export function previewLines({ plain, syncedLrc }: LyricsCandidate): string {
  return sungLines(plain ?? syncedLrc ?? '')
    .slice(0, PREVIEW_LINES)
    .join('\n');
}

/** Whether a result's words are the ones `shown`, timed or plain. */
export function isSameWords(
  { plain, syncedLrc }: LyricsCandidate,
  shown: { synced: readonly { text: string }[] | null; plain: string | null }
): boolean {
  const current = shown.synced?.length
    ? shown.synced.map(line => line.text).join('\n')
    : (shown.plain ?? '');
  const words = sungLines((shown.synced?.length ? syncedLrc : plain) ?? '').join('\n');
  return words.length > 0 && words === sungLines(current).join('\n');
}
