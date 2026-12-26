import { View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import { SettingsGroup, SettingsRow } from '@/components/settings/SettingsRow';
import { IconButton } from '@/components/ui/icon-button';
import { WindowHeader, useWindowInset, useWindowScroll } from '@/components/window/WindowHeader';
import { LICENSES } from '@/lib/licenses';
import { colors } from '@/lib/theme';

/** The open source software behind YouTube in the app, each with its notice. */
export default function LicensesScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const topInset = useWindowInset();
  const { scrollY, onScroll } = useWindowScroll();

  return (
    <View className="flex-1 bg-background">
      <Animated.ScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentContainerStyle={{ paddingTop: topInset, paddingBottom: insets.bottom + 32 }}
      >
        <SettingsGroup title="YouTube support">
          {LICENSES.map(({ id, name, version, license }) => (
            <SettingsRow
              key={id}
              label={`${name} ${version}`.trim()}
              hint={license}
              onPress={() => router.push({ pathname: '/licenses/[id]', params: { id } })}
            >
              <ChevronRight size={20} color={colors.mutedForeground} />
            </SettingsRow>
          ))}
        </SettingsGroup>
      </Animated.ScrollView>
      <WindowHeader
        title="Licenses"
        photo="snow"
        scrollY={scrollY}
        leading={
          <IconButton
            icon={ArrowLeft}
            color={colors.foreground}
            accessibilityLabel="Back"
            onPress={() => router.back()}
          />
        }
      />
    </View>
  );
}
