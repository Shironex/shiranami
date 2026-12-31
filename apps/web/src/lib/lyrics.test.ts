import { describe, expect, it } from 'vitest';
import {
  findActiveLine,
  shiftLines,
  isInstrumentalGap,
  KARAOKE_MAX_LINE_SECONDS,
  KARAOKE_MIN_LINE_SECONDS,
  karaokeElapsed,
  karaokeLineDuration,
  karaokeTokens,
} from './lyrics';

const LINES = [{ time: 0 }, { time: 8 }, { time: 16 }, { time: 40 }, { time: 48 }];

describe('findActiveLine', () => {
  it('returns the last line at or before the current time', () => {
    expect(findActiveLine(LINES, 0)).toBe(0);
    expect(findActiveLine(LINES, 15.9)).toBe(1);
    expect(findActiveLine(LINES, 100)).toBe(4);
  });

  it('returns -1 before the first timestamp', () => {
    expect(findActiveLine([{ time: 5 }], 2)).toBe(-1);
  });
});

describe('isInstrumentalGap', () => {
  it('is false for missing or empty lines', () => {
    expect(isInstrumentalGap(null, -1, 10)).toBe(false);
    expect(isInstrumentalGap([], -1, 10)).toBe(false);
  });

  it('breathes inside a ≥6s stretch once the lead has elapsed', () => {
    // 16 → 40 is a 24s stretch; the lead ends at 18.5.
    expect(isInstrumentalGap(LINES, 2, 18.4)).toBe(false);
    expect(isInstrumentalGap(LINES, 2, 18.6)).toBe(true);
    expect(isInstrumentalGap(LINES, 2, 39.9)).toBe(true);
    expect(isInstrumentalGap(LINES, 2, 40)).toBe(false);
  });

  it('ignores stretches under six seconds', () => {
    // 40 → 48 is 8s (counts); 0 → 8 is 8s (counts); use a tight fixture.
    const tight = [{ time: 0 }, { time: 5 }, { time: 30 }];
    expect(isInstrumentalGap(tight, 0, 4)).toBe(false);
  });

  it('covers a long intro before the first line, with a shorter lead', () => {
    const lateStart = [{ time: 12 }, { time: 20 }];
    expect(isInstrumentalGap(lateStart, -1, 0.5)).toBe(false);
    expect(isInstrumentalGap(lateStart, -1, 2)).toBe(true);
    expect(isInstrumentalGap(lateStart, -1, 11.9)).toBe(true);
  });

  it('never reads the unknowable outro as a gap', () => {
    expect(isInstrumentalGap(LINES, 4, 60)).toBe(false);
  });
});

describe('karaokeLineDuration', () => {
  const line = (time: number, text = 'la la la') => ({ time, text });

  it('runs over the gap to the next line', () => {
    expect(karaokeLineDuration([line(0), line(4.5)], 0)).toBe(4.5);
    expect(karaokeLineDuration([line(10), line(18)], 0)).toBe(8);
  });

  it('caps a long instrumental gap with a text-length estimate', () => {
    // 20 chars * 0.12s = 2.4s, well short of the 30s gap.
    expect(karaokeLineDuration([line(0, 'a'.repeat(20)), line(30)], 0)).toBeCloseTo(2.4);
    // Very long text still never exceeds the cap.
    expect(karaokeLineDuration([line(0, 'a'.repeat(200)), line(30)], 0)).toBe(
      KARAOKE_MAX_LINE_SECONDS
    );
  });

  it('gives the last line a text-length estimate with a floor', () => {
    expect(karaokeLineDuration([line(0, 'hi')], 0)).toBe(KARAOKE_MIN_LINE_SECONDS);
    expect(karaokeLineDuration([line(0), line(5, 'a'.repeat(30))], 1)).toBeCloseTo(3.6);
  });

  it('never exceeds a gap just over the cap, and floors duplicate timestamps', () => {
    expect(karaokeLineDuration([line(0, 'a'.repeat(200)), line(8.5)], 0)).toBe(8);
    expect(karaokeLineDuration([line(3), line(3)], 0)).toBeGreaterThan(0);
  });
});

describe('karaokeElapsed', () => {
  it('measures playback into the line, clamped to the animation span', () => {
    expect(karaokeElapsed(12, 10, 4)).toBe(2);
    expect(karaokeElapsed(9, 10, 4)).toBe(0);
    expect(karaokeElapsed(20, 10, 4)).toBe(4);
  });
});

describe('karaokeTokens', () => {
  it('spreads words across the line by character length', () => {
    const tokens = karaokeTokens('ab cdef gh', 8);
    const words = tokens.filter(t => t.isWord);

    expect(words.map(w => w.text)).toEqual(['ab', 'cdef', 'gh']);
    expect(words[0].start).toBe(0);
    expect(words[1].start).toBeCloseTo(2);
    expect(words[1].duration).toBeCloseTo(4);
    expect(words[2].start).toBeCloseTo(6);
    expect(words[2].start + words[2].duration).toBeCloseTo(8);
  });

  it('keeps the whitespace so the tokens join back into the original text', () => {
    const text = '  Hello,   world  again ';
    expect(
      karaokeTokens(text, 3)
        .map(t => t.text)
        .join('')
    ).toBe(text);
  });

  it('returns no words for blank text', () => {
    expect(karaokeTokens('', 3)).toEqual([]);
    expect(karaokeTokens('   ', 3).some(t => t.isWord)).toBe(false);
  });
});

describe('shiftLines', () => {
  const lines = [{ time: 1, text: 'a' }];

  it('moves lines later for a positive offset and earlier for a negative one', () => {
    expect(shiftLines(lines, 500)?.[0].time).toBe(1.5);
    expect(shiftLines(lines, -1500)?.[0].time).toBe(-0.5);
  });

  it('keeps the same array when there is nothing to shift', () => {
    expect(shiftLines(lines, 0)).toBe(lines);
    expect(shiftLines(null, 500)).toBeNull();
  });
});
