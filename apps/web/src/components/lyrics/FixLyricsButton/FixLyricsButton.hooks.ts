import { useTranslation } from 'react-i18next';
import { useLyricsRepairQuery } from '@/hooks/queries/useLyricsRepair';
import { isRadioTrack } from '@/lib/utils';
import { useLyricsRepairStore } from '@/stores/useLyricsRepairStore';
import { usePlaybackStore } from '@/stores/usePlaybackStore';
import type { IFixLyricsButtonProps, IFixLyricsButtonView } from './FixLyricsButton.types';

export function useFixLyricsButton({ variant }: IFixLyricsButtonProps): IFixLyricsButtonView {
  const { t } = useTranslation('lyrics');
  const currentTrack = usePlaybackStore(s => s.currentTrack);
  const open = useLyricsRepairStore(s => s.open);
  // A radio stream has no library row to keep a repair on.
  const track = currentTrack && !isRadioTrack(currentTrack.filePath) ? currentTrack : null;
  const choice = useLyricsRepairQuery(track?.id ?? null).data?.choice;

  return {
    track,
    label: variant === 'empty' ? t('repair.searchAction') : t('repair.fix'),
    hint: variant === 'empty' && choice === 'none' ? t('repair.markedNone') : null,
    onOpen: () => {
      if (track) open(track);
    },
  };
}
