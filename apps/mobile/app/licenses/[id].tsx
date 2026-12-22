import { useMemo } from 'react';
import { View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import { IconButton } from '@/components/ui/icon-button';
import { Text } from '@/components/ui/text';
import { WindowHeader, useWindowInset, useWindowScroll } from '@/components/window/WindowHeader';
import { LICENSES } from '@/lib/licenses';
import { colors } from '@/lib/theme';

/** One notice in full. A list, since Python's alone runs to many screens. */
export default function LicenseScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const topInset = useWindowInset();
  const { scrollY, onScroll } = useWindowScroll();
  const entry = LICENSES.find(license => license.id === id);
  const paragraphs = useMemo(() => entry?.text.split('\n\n') ?? [], [entry]);

  return (
    <View className="flex-1 bg-background">
      <Animated.FlatList
        data={paragraphs}
        keyExtractor={(_, index) => String(index)}
        renderItem={({ item }) => (
          <Text variant="meta" selectable className="px-6 pb-3">
            {item}
          </Text>
        )}
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentContainerStyle={{ paddingTop: topInset + 12, paddingBottom: insets.bottom + 32 }}
      />
      <WindowHeader
        title={entry?.name ?? 'License'}
        subtitle={entry?.license}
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
