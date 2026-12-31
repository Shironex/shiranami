import { clamp, clamp01 } from '@shiranami/shared';
import { acceptStoreHmr, createPersistedStore } from '@/lib/createPersistedStore';

/**
 * Playback speed and reverb: the "slowed + reverb" and "sped up" sounds.
 *
 * One global choice for every library song until it is turned off. The audio
 * engine applies it per deck and leaves radio and search previews alone (see
 * `lib/playbackSpeed`).
 */

const STORE_KEY = 'shiranami.speed-store';

export const NORMAL_SPEED = 1;
export const SPEED_MIN = 0.7;
export const SPEED_MAX = 1.3;
export const SPEED_STEP = 0.01;
export const REVERB_STEP = 0.01;

export const SPEED_PRESET_IDS = ['normal', 'slowed', 'slowedReverb', 'spedUp'] as const;
export type SpeedPresetId = (typeof SPEED_PRESET_IDS)[number];

interface PersistedSpeedState {
  /** Playback rate; pitch follows it, like a record. */
  speed: number;
  /** Reverb amount, 0 (off) to 1. */
  reverb: number;
}

export const SPEED_PRESETS: Record<SpeedPresetId, PersistedSpeedState> = {
  normal: { speed: NORMAL_SPEED, reverb: 0 },
  slowed: { speed: 0.85, reverb: 0 },
  slowedReverb: { speed: 0.85, reverb: 0.5 },
  spedUp: { speed: 1.2, reverb: 0 },
};

interface SpeedActions {
  setSpeed: (speed: number) => void;
  setReverb: (reverb: number) => void;
  applyPreset: (id: SpeedPresetId) => void;
}

export type SpeedState = PersistedSpeedState & SpeedActions;

/** Whole hundredths, so slider arithmetic never leaves 0.8500000000000001. */
function toHundredths(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Finite numbers only: `Number()` would read '', false and [] as 0, true as 1. */
function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function sanitizeSpeed(value: unknown): number {
  return isNumber(value) ? toHundredths(clamp(value, SPEED_MIN, SPEED_MAX)) : NORMAL_SPEED;
}

function sanitizeReverb(value: unknown): number {
  return isNumber(value) ? toHundredths(clamp01(value)) : 0;
}

/** The preset the current values match, or null for a mix of the user's own. */
export function matchSpeedPreset({ speed, reverb }: PersistedSpeedState): SpeedPresetId | null {
  return (
    SPEED_PRESET_IDS.find(
      id => SPEED_PRESETS[id].speed === speed && SPEED_PRESETS[id].reverb === reverb
    ) ?? null
  );
}

export const useSpeedStore = createPersistedStore<SpeedState>(
  set => ({
    ...SPEED_PRESETS.normal,
    setSpeed: speed => set({ speed: sanitizeSpeed(speed) }),
    setReverb: reverb => set({ reverb: sanitizeReverb(reverb) }),
    applyPreset: id => set({ ...SPEED_PRESETS[id] }),
  }),
  {
    name: STORE_KEY,
    partialize: ({ speed, reverb }) => ({ speed, reverb }),
    sanitize: (persisted, current) => {
      if (!persisted || typeof persisted !== 'object') return current;
      const raw = persisted as Partial<Record<keyof PersistedSpeedState, unknown>>;
      return {
        ...current,
        speed: sanitizeSpeed(raw.speed),
        reverb: sanitizeReverb(raw.reverb),
      };
    },
  }
);

acceptStoreHmr(useSpeedStore, import.meta.hot);
