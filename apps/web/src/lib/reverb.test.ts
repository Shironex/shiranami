import { describe, expect, it } from 'vitest';
import { REVERB_SECONDS, createImpulse, reverbLevels } from './reverb';

const RATE = 16_000;

function energy(samples: Float32Array): number {
  return samples.reduce((sum, value) => sum + value * value, 0);
}

function slice(samples: Float32Array, fromSeconds: number, toSeconds: number): Float32Array {
  return samples.subarray(Math.round(fromSeconds * RATE), Math.round(toSeconds * RATE));
}

describe('createImpulse', () => {
  const room = createImpulse(RATE, 1);

  /** Power gain for noise with a song's falling spectrum, by direct probing. */
  function musicGain(samples: Float32Array, rate: number): number {
    let gain = 0;
    let weight = 0;
    for (let hz = 60; hz < 7000; hz *= 1.03) {
      // One turn of a phasor per sample: a sine per sample takes seconds.
      const turnRe = Math.cos((2 * Math.PI * hz) / rate);
      const turnIm = Math.sin((2 * Math.PI * hz) / rate);
      let phaseRe = 1;
      let phaseIm = 0;
      let re = 0;
      let im = 0;
      for (const value of samples) {
        re += value * phaseRe;
        im += value * phaseIm;
        const next = phaseRe * turnRe - phaseIm * turnIm;
        phaseIm = phaseRe * turnIm + phaseIm * turnRe;
        phaseRe = next;
      }
      // Log-spaced probes, so each stands for a band as wide as its frequency.
      const share = hz / (1 + (hz / 500) ** 2);
      gain += share * (re * re + im * im);
      weight += share;
    }
    return gain / weight;
  }

  it.each([16_000, 48_000])('returns music at the level it was sent, at %i Hz', rate => {
    const samples = createImpulse(rate, 1);
    expect(samples).toHaveLength(Math.round(REVERB_SECONDS * rate));
    expect(samples.every(Number.isFinite)).toBe(true);
    const gain = musicGain(samples, rate);
    expect(gain).toBeGreaterThan(0.6);
    expect(gain).toBeLessThan(1.6);
  });

  it('waits before the first reflection and starts and ends without a step', () => {
    expect(energy(slice(room, 0, 0.018))).toBe(0);
    expect(Math.abs(room[Math.round(0.018 * RATE) + 1])).toBeLessThan(0.002);
    expect(room.at(-1)).toBeCloseTo(0, 6);
  });

  it('dies away', () => {
    const levels = [0.1, 0.6, 1.1, 1.6].map(at => energy(slice(room, at, at + 0.3)));
    for (let i = 1; i < levels.length; i++) expect(levels[i]).toBeLessThan(levels[i - 1] / 5);
  });

  it('is the same room every time, and a different one per channel', () => {
    expect(createImpulse(RATE, 1)).toEqual(room);
    expect(createImpulse(RATE, 2)).not.toEqual(room);
  });
});

describe('reverbLevels', () => {
  it('is out of the way at 0', () => {
    expect(reverbLevels(0)).toEqual({ wet: 0, trim: 1 });
  });

  it('holds the overall power steady as the amount rises', () => {
    let last = 0;
    for (const amount of [0.1, 0.5, 1]) {
      const { wet, trim } = reverbLevels(amount);
      expect(wet).toBeGreaterThan(last);
      expect(trim ** 2 * (1 + wet ** 2)).toBeCloseTo(1, 10);
      last = wet;
    }
  });
});
