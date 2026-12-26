import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { WindowHeader, useWindowInset, useWindowScroll } from '@/components/window/WindowHeader';

/** The Search tab without a server: what is missing and where to add it. */
export function NoServer() {
  const router = useRouter();
  const topInset = useWindowInset();
  const { scrollY } = useWindowScroll();
  return (
    <View className="flex-1 bg-background">
      <View style={{ paddingTop: topInset }}>
        <EmptyState
          title="No server set"
          body="YouTube search and saving songs need your own Shiranami server. Your library and radio work without it."
        >
          <Button
            label="Add a server"
            variant="tonal"
            onPress={() => router.push({ pathname: '/settings', params: { server: '1' } })}
          />
        </EmptyState>
      </View>
      <WindowHeader title="Search" scrollY={scrollY} photo="summer" />
    </View>
  );
}
