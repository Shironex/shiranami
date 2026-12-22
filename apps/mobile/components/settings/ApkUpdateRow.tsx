import { useEffect } from 'react';
import { View } from 'react-native';
import Smartphone from 'lucide-react-native/icons/smartphone';
import { SettingsRow } from '@/components/settings/SettingsRow';
import { Button } from '@/components/ui/button';
import { useApkUpdate } from '@/hooks/useApkUpdate';
import { useNow } from '@/hooks/useNow';
import { openReleasePage } from '@/lib/apk-release';
import { timeAgo } from '@/lib/sync-copy';

function resultLine(state: ReturnType<typeof useApkUpdate>, now: number): string {
  if (state.checking) return 'Checking GitHub';
  if (state.failed) return 'Could not check. Try again later.';
  if (state.checkedAt === null) return 'Not checked yet';
  const when = `checked ${timeAgo(new Date(state.checkedAt).toISOString(), now)}`;
  if (state.available) return `${state.available.version} is available, ${when}`;
  if (!state.latest) return `No Android download found, ${when}`;
  return `Up to date, ${when}`;
}

/**
 * The installed APK and what the last look at GitHub releases found. Separate
 * from the over the air row above it, which only replaces the JavaScript.
 */
export function ApkUpdateRow() {
  const state = useApkUpdate();
  const now = useNow(30000);
  const { installed, available, checking, load, checkNow } = state;

  useEffect(() => {
    load();
  }, [load]);

  return (
    <View>
      <SettingsRow
        label={`Android app ${installed ?? ''}`.trim()}
        hint={resultLine(state, now)}
        icon={Smartphone}
      >
        <Button
          variant="text"
          size="compact"
          label="Check"
          accessibilityLabel="Check for a new Android app"
          disabled={checking}
          onPress={checkNow}
        />
      </SettingsRow>
      {available && (
        <View className="items-start px-2 pb-3">
          <Button
            variant="tonal"
            size="compact"
            label="Open release page"
            onPress={() => openReleasePage(available)}
          />
        </View>
      )}
    </View>
  );
}
