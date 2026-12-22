import SquarePlay from 'lucide-react-native/icons/square-play';
import { SettingsRow } from '@/components/settings/SettingsRow';
import { Button } from '@/components/ui/button';
import { useNow } from '@/hooks/useNow';
import { useYtDlp } from '@/hooks/useYtDlp';
import { timeAgo } from '@/lib/sync-copy';
import { updateErrorLine } from '@/lib/youtube-copy';

function resultLine(state: ReturnType<typeof useYtDlp>, now: number): string {
  if (state.checking) return 'Looking for an update';
  if (state.failure) return updateErrorLine(state.failure);
  if (state.checkedAt === null) return 'Updates by itself when you search';
  return `Up to date, checked ${timeAgo(new Date(state.checkedAt).toISOString(), now)}`;
}

/**
 * The part that talks to YouTube (yt-dlp). It updates apart from the app, since
 * YouTube changes more often than the app does.
 */
export function YouTubeRow() {
  const state = useYtDlp();
  const now = useNow(30000);
  return (
    <SettingsRow
      label={`YouTube ${state.version ?? ''}`.trim()}
      hint={resultLine(state, now)}
      icon={SquarePlay}
    >
      <Button
        variant="text"
        size="compact"
        label="Check"
        accessibilityLabel="Check for new YouTube support"
        disabled={state.checking}
        onPress={state.checkNow}
      />
    </SettingsRow>
  );
}
