/**
 * The reverb's impulse response and gain staging. The nodes live in
 * `lib/audioAnalyser`; this is the arithmetic, kept pure so it can be tested.
 */

/** Length of the generated room, in seconds. */
export const REVERB_SECONDS = 2.4;
/** Time for the tail to fall by 60 dB. */
const DECAY_SECONDS = 2;
/** Gap before the first reflection, so the reverb sits behind the song. */
const PRE_DELAY_SECONDS = 0.018;
/** Onset ramp after the gap; a hard edge would add a second attack. */
const ONSET_SECONDS = 0.012;
/** Fade at the very end, so the response does not stop on a step. */
const RELEASE_SECONDS = 0.15;
/** Air: the tail loses its top end as it decays. */
const BRIGHT_HZ = 6000;
const DARK_HZ = 1200;
/** Keeps bass out of the room, where it would only turn to mud. */
const LOW_CUT_HZ = 180;
/**
 * Where a song's long-term spectrum starts to fall off. The room is levelled
 * against noise shaped like that, not white noise: its own response sits right
 * where music is loudest, so a white-noise level would return songs far too loud.
 */
const MUSIC_ROLLOFF_HZ = 500;
/** ln(1000): 60 dB as a natural exponent. */
const DECAY_60_DB = Math.log(1000);

/** Reverb level relative to the dry signal at the top of the slider. */
const MAX_WET = 0.8;

/** Small seeded noise source (mulberry32), so the room is always the same one. */
function createNoise(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 31 - 1;
  };
}

/** One-pole smoothing coefficient for a cutoff frequency. */
function onePole(hz: number, sampleRate: number): number {
  return 1 - Math.exp((-2 * Math.PI * hz) / sampleRate);
}

/**
 * One channel of the room: decaying, darkening noise at unit gain for music.
 * Unit gain means the reverb comes back about as loud as what was sent into it,
 * at any sample rate and in either engine (the convolver's own normalization
 * is off for that reason). Different seeds give the two channels their width.
 */
export function createImpulse(sampleRate: number, seed: number): Float32Array<ArrayBuffer> {
  const length = Math.round(REVERB_SECONDS * sampleRate);
  const out = new Float32Array(length);
  const noise = createNoise(seed);
  const lowCut = onePole(LOW_CUT_HZ, sampleRate);
  let low = 0;
  let smooth = 0;
  const rolloff = onePole(MUSIC_ROLLOFF_HZ, sampleRate);
  let shaped = 0;
  let shapedEnergy = 0;

  for (let i = Math.round(PRE_DELAY_SECONDS * sampleRate); i < length; i++) {
    const t = i / sampleRate - PRE_DELAY_SECONDS;
    const cutoff = DARK_HZ + (BRIGHT_HZ - DARK_HZ) * Math.exp(-3 * t);
    smooth += onePole(cutoff, sampleRate) * (noise() - smooth);
    low += lowCut * (smooth - low);
    const envelope =
      Math.exp((-DECAY_60_DB * t) / DECAY_SECONDS) *
      Math.min(1, t / ONSET_SECONDS) *
      Math.min(1, (length - 1 - i) / (RELEASE_SECONDS * sampleRate));
    out[i] = (smooth - low) * envelope;
    shaped += rolloff * (out[i] - shaped);
    shapedEnergy += shaped * shaped;
  }

  // What the roll-off alone does to noise, so only the room's gain is left.
  const scale = Math.sqrt(rolloff / (2 - rolloff) / shapedEnergy);
  for (let i = 0; i < length; i++) out[i] *= scale;
  return out;
}

/** Gains for a reverb amount: the return level, and the trim that pays for it. */
export interface IReverbLevels {
  readonly wet: number;
  readonly trim: number;
}

/**
 * The tail is uncorrelated with the song, so their powers add: trimming both by
 * `1 / sqrt(1 + wet²)` keeps the overall loudness level as the amount moves,
 * and leaves the limiter only the odd peak instead of steady gain reduction.
 */
export function reverbLevels(amount: number): IReverbLevels {
  const wet = MAX_WET * amount;
  return { wet, trim: 1 / Math.sqrt(1 + wet * wet) };
}
