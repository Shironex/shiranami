import { describe, expect, it } from 'vitest';
import type { LyricsCandidate } from '@shiranami/contracts';
import { isSameWords, previewLines, sortCandidates } from './lyricsSearch';

function candidate(id: number, extra: Partial<LyricsCandidate>): LyricsCandidate {
  return {
    id,
    title: 'Song',
    artist: 'Artist',
    album: null,
    durationSeconds: null,
    syncedLrc: null,
    plain: 'words',
    ...extra,
  };
}

describe('sortCandidates', () => {
  it('puts this song length first, then timed lyrics, keeping the given order', () => {
    const sorted = sortCandidates(
      [
        candidate(1, { durationSeconds: 300 }),
        candidate(2, { durationSeconds: 101 }),
        candidate(3, { durationSeconds: 99, syncedLrc: '[00:01.00]x' }),
        candidate(4, { syncedLrc: '[00:01.00]x' }),
        candidate(5, {}),
      ],
      100
    );

    expect(sorted.map(result => result.id)).toEqual([3, 2, 4, 1, 5]);
  });
});

describe('previewLines', () => {
  it('shows two sung lines without timestamps', () => {
    expect(
      previewLines(candidate(1, { plain: null, syncedLrc: '[00:01.00] One\n[00:02.00]\nTwo\n3' }))
    ).toBe('One\nTwo');
  });
});

describe('isSameWords', () => {
  const candidate = {
    id: 1,
    title: 'Song',
    artist: 'Artist',
    album: null,
    durationSeconds: 100,
    syncedLrc: '[00:01.00]One\n[00:02.00]\n[00:03.00]Two',
    plain: null,
  };

  it('matches timed words whatever their timing is now', () => {
    const synced = [{ text: 'One' }, { text: '' }, { text: 'Two' }];
    expect(isSameWords(candidate, { synced, plain: null })).toBe(true);
  });

  it('does not match other words or an empty song', () => {
    expect(isSameWords(candidate, { synced: [{ text: 'One' }], plain: null })).toBe(false);
    expect(isSameWords(candidate, { synced: null, plain: null })).toBe(false);
  });
});
