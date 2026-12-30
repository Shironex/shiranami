import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useUIStore } from '@/stores/useUIStore';
import { useInterfaceStore } from '@/stores/useInterfaceStore';
import { useCompactStore } from '@/stores/useCompactStore';
import { useEqStore } from '@/stores/useEqStore';
import { useAmbientStore } from '@/stores/useAmbientStore';
import { useShowSpeedControl } from '@/hooks/useShowSpeedControl';
import { useSpeedActive } from '@/lib/playbackSpeed';
import { formatBindingLabel } from '@/lib/keymap';
import { useKeymapStore } from '@/stores/useKeymapStore';
import type { IPlayerOverflowMenuView } from './PlayerOverflowMenu.types';

export function usePlayerOverflowMenu(): IPlayerOverflowMenuView {
  const { t } = useTranslation('player');
  const compactBinding = useKeymapStore(s => s.bindings.compactMode);
  const showVisualizer = useUIStore(s => s.showVisualizer);
  const toggleVisualizer = useUIStore(s => s.toggleVisualizer);
  const setCompactMode = useCompactStore(s => s.setCompactMode);
  const eqEnabled = useEqStore(s => s.enabled);
  const eqPreset = useEqStore(s => s.preset);
  // Mirror the PlayerBar element toggles so a hidden control stays hidden in
  // the narrow-width overflow too. The parent renders this menu only when at
  // least one of them is visible.
  const showSleepTimer = useInterfaceStore(s => s.playerSleepTimer);
  const showEqualizer = useInterfaceStore(s => s.playerEqualizer);
  const showAmbience = useInterfaceStore(s => s.playerAmbience);
  const ambienceEnabled = useAmbientStore(s => s.enabled);
  const showSpeed = useShowSpeedControl();
  const speedActive = useSpeedActive();
  const showCompactButton = useInterfaceStore(s => s.playerCompactButton);
  const showVisualizerButton = useInterfaceStore(s => s.playerVisualizerButton);

  const hasActive =
    (showVisualizerButton && showVisualizer) ||
    (showEqualizer && eqEnabled && eqPreset !== 'flat') ||
    (showAmbience && ambienceEnabled) ||
    speedActive;

  const onEnterCompact = useCallback(() => {
    void setCompactMode(true);
  }, [setCompactMode]);

  return {
    t,
    hasActive,
    showVisualizer,
    showSleepTimer,
    showEqualizer,
    showAmbience,
    showSpeed,
    showCompactButton,
    showVisualizerButton,
    compactTooltip: t('compactModeTooltip', { shortcut: formatBindingLabel(compactBinding) }),
    onEnterCompact,
    onToggleVisualizer: toggleVisualizer,
  };
}
