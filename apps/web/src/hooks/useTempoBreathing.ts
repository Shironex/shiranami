import { useEffect, useState } from 'react';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import { useSpeedStore } from '@/stores/useSpeedStore';
import { useUIStore } from '@/stores/useUIStore';
import { useDecorativeMotion } from '@/hooks/useDecorativeMotion';
import { BEAT_PROPS, breathingPeriods, type IBreathingPeriods } from '@/lib/tempoBreathing';

/** How long the speed has to rest before the breathing follows it. */
const SPEED_SETTLE_MS = 400;

export interface ITempoBreathing {
  /** Breathing engages: BPM known, toggle on, decorative motion allowed. */
  readonly active: boolean;
  /** The calm periods, or null when breathing is inactive. */
  readonly periods: IBreathingPeriods | null;
}

/**
 * The playback speed once it has stopped moving. Dragging the slider would
 * otherwise re-write the running animations' durations on every step, the same
 * phase strobing the publisher below avoids between tracks.
 */
function useSettledSpeed(): number {
  const speed = useSpeedStore(s => s.speed);
  const [settled, setSettled] = useState(speed);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(speed), SPEED_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [speed]);
  return settled;
}

/**
 * Read side of tempo-locked breathing: derives whether the app breathes with
 * the current track and at which periods, at the tempo it is heard at (the
 * stored BPM times the playback speed; streams carry no BPM). Inactive whenever
 * the track has no stored BPM (unanalysed, undetectable, or a radio stream),
 * the settings toggle is off, or decorative motion is suppressed (reduced
 * motion or low-performance mode); consumers then keep their fixed-period
 * animations.
 */
export function useTempoBreathing(): ITempoBreathing {
  const bpm = usePlaybackStore(s => s.currentTrack?.bpm ?? null);
  const enabled = useUIStore(s => s.tempoBreathingEnabled);
  const motionOk = useDecorativeMotion();
  const speed = useSettledSpeed();
  const periods = enabled && motionOk ? breathingPeriods(bpm, speed) : null;
  return { active: periods !== null, periods };
}

/**
 * Write side, mounted once in App: publishes the beat custom properties on
 * `<html>` (the `applyArtProperties` / `applyAccent` precedent) so surfaces
 * with no playback subscription — the mascot float utility — breathe too.
 *
 * The values change discretely at track boundaries rather than tweening:
 * continuously re-writing a running CSS animation's duration re-divides its
 * elapsed time and strobes the phase. The dominant surface (the bloom)
 * composes with the visual crossfade instead — each incoming bloom slot
 * starts its swell at phase zero and cross-dissolves over the outgoing one.
 */
export function useTempoBreathingPublisher(): void {
  const { periods } = useTempoBreathing();
  const beat = periods?.beat ?? null;
  const bloom = periods?.bloom ?? null;
  const float = periods?.float ?? null;
  const pulse = periods?.pulse ?? null;

  useEffect(() => {
    const style = document.documentElement.style;
    if (beat === null || bloom === null || float === null || pulse === null) {
      Object.values(BEAT_PROPS).forEach(prop => style.removeProperty(prop));
      return;
    }
    style.setProperty(BEAT_PROPS.beat, `${beat}s`);
    style.setProperty(BEAT_PROPS.bloom, `${bloom}s`);
    style.setProperty(BEAT_PROPS.float, `${float}s`);
    style.setProperty(BEAT_PROPS.pulse, `${pulse}s`);
    return () => {
      Object.values(BEAT_PROPS).forEach(prop => style.removeProperty(prop));
    };
  }, [beat, bloom, float, pulse]);
}
