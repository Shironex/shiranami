import { savingLine, searchErrorLine, trackErrorLine, updateErrorLine } from '@/lib/youtube-copy';
import { youtubeFailure, type YouTubeFailure } from '@/modules/youtube-audio';
import { makeSave } from './support/youtube-audio';

/** What fits on the one line under a row, on a small phone. */
const ROW_CHARS = 42;

describe('youtube copy', () => {
  it('has its own row line for each reason a song can fail', () => {
    const reasons: YouTubeFailure[] = [
      ...(['age_restricted', 'region', 'live', 'private', 'members', 'unavailable'] as const),
      ...(['bot_check', 'rate_limited', 'offline', 'network', 'no_space', 'failed'] as const),
    ];
    const lines = reasons.map(trackErrorLine);
    expect(new Set(lines).size).toBe(reasons.length);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(ROW_CHARS);
  });

  it('never sends anyone to a server', () => {
    const all: YouTubeFailure[] = ['offline', 'network', 'bot_check', 'rate_limited', 'failed'];
    for (const reason of all) {
      expect(searchErrorLine(reason)).not.toMatch(/server|key/i);
      expect(trackErrorLine(reason)).not.toMatch(/server|key/i);
    }
  });

  it('says when an update could not be verified', () => {
    expect(updateErrorLine('signature')).toMatch(/couldn't be verified/);
    expect(updateErrorLine('checksum')).toMatch(/couldn't be verified/);
  });

  it('shows where a save is, in whole percents', () => {
    expect(savingLine(makeSave())).toBe('Waiting to save');
    expect(savingLine(makeSave({ state: 'offline' }))).toBe('Waiting for a connection');
    expect(savingLine(makeSave({ state: 'preparing' }))).toBe('Getting ready');
    expect(savingLine(makeSave({ state: 'saving', written: 429, total: 1000 }))).toBe('Saving 42%');
    expect(savingLine(makeSave({ state: 'saving' }))).toBe('Saving 0%');
  });
});

describe('youtubeFailure', () => {
  it('reads the code of a native error and nothing else', () => {
    expect(youtubeFailure(Object.assign(new Error('x'), { code: 'region' }))).toBe('region');
    expect(youtubeFailure(Object.assign(new Error('x'), { code: 'ERR_OTHER' }))).toBe('failed');
    expect(youtubeFailure(null)).toBe('failed');
  });
});
