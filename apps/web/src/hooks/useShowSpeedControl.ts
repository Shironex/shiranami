import { useInterfaceStore } from '@/stores/useInterfaceStore';
import { matchSpeedPreset, useSpeedStore } from '@/stores/useSpeedStore';

/**
 * Whether the speed button is on show (player bar, its overflow menu, compact
 * player). Hidden by the player bar setting, except while speed or reverb is
 * on: a song that sounds different always has its way back in reach.
 */
export function useShowSpeedControl(): boolean {
  const chosen = useInterfaceStore(s => s.playerSpeed);
  const isOn = useSpeedStore(s => matchSpeedPreset(s) !== 'normal');
  return chosen || isOn;
}
