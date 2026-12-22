import { useEffect } from 'react';
import { Platform, View } from 'react-native';
import X from 'lucide-react-native/icons/x';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Text } from '@/components/ui/text';
import { useApkUpdate } from '@/hooks/useApkUpdate';
import { openReleasePage } from '@/lib/apk-release';

function Notice({ bottom }: { bottom: number }) {
  const { notice, checkOnStart, dismiss } = useApkUpdate();

  useEffect(() => {
    checkOnStart();
  }, [checkOnStart]);

  if (!notice) return null;
  return (
    <View
      className="absolute left-3 right-3 flex-row items-center rounded-xl border border-border bg-raised py-1 pl-4 pr-1"
      style={{ bottom, zIndex: 20 }}
      accessibilityLiveRegion="polite"
    >
      <Text variant="option" numberOfLines={2} className="flex-1 text-soft-foreground">
        Shiranami {notice.version} is out
      </Text>
      <Button
        variant="text"
        size="compact"
        label="Get it"
        accessibilityLabel={`Open the release page for ${notice.version}`}
        onPress={() => openReleasePage(notice)}
      />
      <IconButton icon={X} size={18} accessibilityLabel="Dismiss" onPress={dismiss} />
    </View>
  );
}

/**
 * Says once per version that a new APK is on GitHub. A new native build, not
 * the over the air update in Settings. Only Android installs APKs.
 */
export function ApkUpdateNotice({ bottom }: { bottom: number }) {
  return Platform.OS === 'android' ? <Notice bottom={bottom} /> : null;
}
