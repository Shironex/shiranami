import { useTranslation } from 'react-i18next';
import { useEffectiveSpeed, useFollowsSpeed } from '@/lib/playbackSpeed';
import { NORMAL_SPEED, useSpeedStore } from '@/stores/useSpeedStore';
import { formatReverb, formatSpeed } from './speedFormat';
import type { ISpeedControlProps, ISpeedControlView } from './SpeedControl.types';

export function useSpeedControl({ side = 'top' }: ISpeedControlProps): ISpeedControlView {
  const { t, i18n } = useTranslation('player');
  const follows = useFollowsSpeed();
  const speed = useEffectiveSpeed();
  const reverb = useSpeedStore(s => (follows ? s.reverb : 0));

  const title = t('speed.title');
  const values = {
    speed: formatSpeed(speed, i18n.language),
    reverb: formatReverb(reverb, i18n.language),
  };
  const changed = speed !== NORMAL_SPEED;

  let label = title;
  if (reverb > 0) label = t('speed.onWithReverb', values);
  else if (changed) label = t('speed.on', values);

  return {
    side,
    label,
    title,
    active: changed || reverb > 0,
    speedLabel: changed ? values.speed : null,
  };
}
