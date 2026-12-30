import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isRadioTrack } from '@/lib/utils';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import {
  REVERB_STEP,
  SPEED_MAX,
  SPEED_MIN,
  SPEED_PRESET_IDS,
  SPEED_STEP,
  matchSpeedPreset,
  useSpeedStore,
} from '@/stores/useSpeedStore';
import { formatReverb, formatSpeed } from '../speedFormat';
import type { ISpeedPanelView } from './SpeedPanel.types';

/** How long the speed slider has to rest before the songs follow it. */
const SPEED_REST_MS = 200;

/**
 * The speed slider's position, applied once it rests. WebKit restarts its audio
 * pipeline on every rate change, a gap of a fifth of a second that is fine once
 * and a stutter on every step of a drag. Holding the store back, rather than the
 * audio, keeps everything that reads the speed in step with what is heard.
 */
function useSpeedDraft() {
  const speed = useSpeedStore(s => s.speed);
  const [draft, setDraft] = useState<number | null>(null);
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; speed: number } | null>(null);

  const settle = useCallback((apply: boolean) => {
    if (!pending.current) return;
    clearTimeout(pending.current.timer);
    if (apply) useSpeedStore.getState().setSpeed(pending.current.speed);
    pending.current = null;
    setDraft(null);
  }, []);

  const change = useCallback(
    (next: number) => {
      if (pending.current) clearTimeout(pending.current.timer);
      pending.current = { timer: setTimeout(() => settle(true), SPEED_REST_MS), speed: next };
      setDraft(next);
    },
    [settle]
  );

  const apply = useCallback(() => settle(true), [settle]);

  // Closing the panel, or the app, right after a change still applies it.
  useEffect(() => {
    window.addEventListener('pagehide', apply);
    return () => {
      window.removeEventListener('pagehide', apply);
      apply();
    };
  }, [apply]);

  return { speed: draft ?? speed, change, apply, discard: () => settle(false) };
}

export function useSpeedPanel(): ISpeedPanelView {
  const { t, i18n } = useTranslation('player');
  const { speed, change, apply, discard } = useSpeedDraft();
  const reverb = useSpeedStore(s => s.reverb);
  const setReverb = useSpeedStore(s => s.setReverb);
  const applyPreset = useSpeedStore(s => s.applyPreset);
  const streaming = usePlaybackStore(s => isRadioTrack(s.currentTrack?.filePath ?? ''));
  const selected = matchSpeedPreset({ speed, reverb });

  return {
    presetsLabel: t('speed.presetsLabel'),
    presets: SPEED_PRESET_IDS.map(id => ({
      id,
      label: t(`speed.presets.${id}`),
      selected: id === selected,
    })),
    rows: [
      {
        id: 'speed',
        label: t('speed.title'),
        value: speed,
        valueLabel: formatSpeed(speed, i18n.language),
        min: SPEED_MIN,
        max: SPEED_MAX,
        step: SPEED_STEP,
        centered: true,
        onChange: change,
        onRelease: apply,
      },
      {
        id: 'reverb',
        label: t('speed.reverb'),
        value: reverb,
        valueLabel: formatReverb(reverb, i18n.language),
        min: 0,
        max: 1,
        step: REVERB_STEP,
        centered: false,
        onChange: setReverb,
      },
    ],
    streamNote: streaming ? t('speed.streamNote') : null,
    onSelectPreset: id => {
      discard();
      applyPreset(id);
    },
  };
}
