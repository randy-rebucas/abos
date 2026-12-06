import { useQuery } from '@tanstack/react-query';
import { Tabs } from 'expo-router';
import { api } from '../../src/lib/api';
import { keys } from '../../src/lib/hooks';
import { colors } from '../../src/theme';

type Unread = { unread: number };

/** Text-only tab labels (no icon font is bundled); the inbox shows its unread count. */
export default function TabsLayout() {
  const inbox = useQuery({
    queryKey: [...keys.notifications, 'unread'],
    queryFn: () => api<Unread>('/me/notifications', { query: { limit: 1 } }),
    refetchInterval: 60_000,
  });
  const unread = inbox.data?.unread ?? 0;
  return (
    <Tabs
      screenOptions={{
        headerTintColor: colors.brand700,
        tabBarActiveTintColor: colors.brand700,
        tabBarInactiveTintColor: colors.inkMuted,
        tabBarIcon: () => null,
        tabBarIconStyle: { display: 'none' },
        tabBarLabelPosition: 'beside-icon',
        tabBarLabelStyle: { fontSize: 13, fontWeight: '600' },
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Aquariums', tabBarLabel: 'Aquariums' }} />
      <Tabs.Screen name="reminders" options={{ title: 'Reminders', tabBarLabel: 'Reminders' }} />
      <Tabs.Screen name="shops" options={{ title: 'Shops', tabBarLabel: 'Shops' }} />
      <Tabs.Screen
        name="inbox"
        options={{
          title: 'Inbox',
          tabBarLabel: unread > 0 ? `Inbox (${unread})` : 'Inbox',
          tabBarAccessibilityLabel: unread > 0 ? `Inbox, ${unread} unread` : 'Inbox',
        }}
      />
      <Tabs.Screen name="account" options={{ title: 'Account', tabBarLabel: 'Account' }} />
    </Tabs>
  );
}
