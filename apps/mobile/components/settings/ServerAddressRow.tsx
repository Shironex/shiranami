import { useState } from 'react';
import { TextInput, View } from 'react-native';
import ChevronDown from 'lucide-react-native/icons/chevron-down';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import Server from 'lucide-react-native/icons/server';
import { SettingsRow } from '@/components/settings/SettingsRow';
import { Text } from '@/components/ui/text';
import { useSettingsContext } from '@/context/SettingsContext';
import { isDroppedDefault, isPublicCleartext, serverAddress } from '@/lib/server-address';
import { colors } from '@/lib/theme';

/** What is wrong with the typed address, if anything. */
function addressNote(typed: string): string | null {
  if (!typed.trim()) return null;
  if (isDroppedDefault(typed)) return "localhost is this phone. Enter your server's address.";
  const address = serverAddress(typed);
  if (!address) return 'Start the address with http:// or https://.';
  if (!isPublicCleartext(address)) return null;
  return 'Not encrypted: others on the way can read what you send, including the key. Use https://.';
}

function summary(typed: string): string {
  const address = serverAddress(typed);
  if (!address) return 'No server set';
  return isPublicCleartext(address) ? 'Server address is not encrypted' : 'Server address';
}

/** Settings > Advanced: the server address, folded until asked for. */
export function ServerAddressRow({ initiallyOpen = false }: { initiallyOpen?: boolean }) {
  const { settings, update } = useSettingsContext();
  const [open, setOpen] = useState(initiallyOpen);
  const note = addressNote(settings.serverUrl);
  const Chevron = open ? ChevronDown : ChevronRight;

  return (
    <View>
      <SettingsRow
        label="Advanced"
        hint={summary(settings.serverUrl)}
        icon={Server}
        onPress={() => setOpen(value => !value)}
        accessibilityLabel="Advanced, server address"
      >
        <Chevron size={20} color={colors.mutedForeground} />
      </SettingsRow>
      {open && (
        <View className="px-2 pb-4 pt-1">
          <Text variant="meta" className="mb-2">
            Your Shiranami server, for YouTube search and saving songs. Your library and radio work
            without it.
          </Text>
          <TextInput
            value={settings.serverUrl}
            onChangeText={url => update('serverUrl', url)}
            placeholder="https://music.example.com"
            placeholderTextColor={colors.mutedForeground}
            selectionColor={colors.primary}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            accessibilityLabel="Server URL"
            className="h-14 rounded-xl border border-border-strong bg-muted px-4 font-body text-[16px] text-foreground focus:border-primary"
          />
          {note && (
            <Text
              variant="meta"
              className="mt-2 text-soft-foreground"
              accessibilityLiveRegion="polite"
            >
              {note}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}
