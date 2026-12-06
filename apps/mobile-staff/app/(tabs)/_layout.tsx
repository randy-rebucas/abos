import { Tabs } from 'expo-router';
import { counts } from '../../src/lib/outbox';
import { useSync } from '../../src/lib/sync';
import { colors } from '../../src/theme';

/** Text-only tab labels (no icon font is bundled); the sync tab shows what waits. */
export default function TabsLayout() {
  const { outbox, owner } = useSync();
  const c = owner ? counts(outbox, owner) : { pending: 0, rejected: 0, conflict: 0 };
  const waiting = c.pending + c.rejected;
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
      <Tabs.Screen name="index" options={{ title: 'Jobs', tabBarLabel: 'Jobs' }} />
      <Tabs.Screen
        name="sync"
        options={{
          title: 'Sync',
          tabBarLabel: waiting > 0 ? `Sync (${waiting})` : 'Sync',
          tabBarAccessibilityLabel: waiting > 0 ? `Sync, ${waiting} waiting` : 'Sync',
        }}
      />
      <Tabs.Screen name="settings" options={{ title: 'Settings', tabBarLabel: 'Settings' }} />
    </Tabs>
  );
}
