import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as Notifications from 'expo-notifications';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Button, Heading, Loading, Muted, Screen } from '../src/components/ui';
import { AuthProvider, useAuth } from '../src/lib/auth';
import { CartsProvider } from '../src/lib/cart';
import { serviceRoute } from '../src/lib/services';
import { orderRoute } from '../src/lib/store';
import { colors } from '../src/theme';

const PUBLIC = new Set(['sign-in', 'register']);

function Gate() {
  const { status, retry } = useAuth();
  const segments = useSegments();
  const router = useRouter();
  const first = segments[0] ?? '';

  useEffect(() => {
    if (status === 'signed_out' && !PUBLIC.has(first)) router.replace('/sign-in');
    if (status === 'signed_in' && PUBLIC.has(first)) router.replace('/');
  }, [status, first, router]);

  // A tapped notification opens the quotation, report, shop, aquarium or inbox it is about.
  useEffect(() => {
    if (status !== 'signed_in') return;
    const sub = Notifications.addNotificationResponseReceivedListener((r) => {
      const data = r.notification.request.content.data as Record<string, unknown> | undefined;
      const aquariumId = typeof data?.aquariumId === 'string' ? data.aquariumId : null;
      const linkId = typeof data?.linkId === 'string' ? data.linkId : null;
      router.push(
        serviceRoute(null, data) ??
          orderRoute(null, data) ??
          (linkId ? `/shops/${linkId}` : aquariumId ? `/aquarium/${aquariumId}` : '/inbox'),
      );
    });
    return () => sub.remove();
  }, [status, router]);

  if (status === 'loading') return <Loading label="Starting" />;
  if (status === 'offline')
    return (
      <Screen>
        <Heading>No connection</Heading>
        <Muted>The app could not reach ABOS. Check your connection and try again.</Muted>
        <Button title="Try again" onPress={() => void retry()} />
      </Screen>
    );

  return (
    <Stack
      screenOptions={{
        headerTintColor: colors.brand700,
        contentStyle: { backgroundColor: colors.canvas },
      }}
    >
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="sign-in" options={{ title: 'Sign in' }} />
      <Stack.Screen name="register" options={{ title: 'Create an account' }} />
      <Stack.Screen name="link-shop" options={{ title: 'Link a shop' }} />
      <Stack.Screen name="aquarium/new" options={{ title: 'New aquarium' }} />
      <Stack.Screen name="aquarium/[id]/index" options={{ title: 'Aquarium' }} />
      <Stack.Screen name="aquarium/[id]/edit" options={{ title: 'Edit aquarium' }} />
      <Stack.Screen name="aquarium/[id]/test" options={{ title: 'Water test' }} />
      <Stack.Screen name="aquarium/[id]/inhabitant" options={{ title: 'Add livestock or plants' }} />
      <Stack.Screen name="aquarium/[id]/equipment" options={{ title: 'Add equipment' }} />
      <Stack.Screen name="aquarium/[id]/maintenance" options={{ title: 'Log maintenance' }} />
      <Stack.Screen name="aquarium/[id]/share" options={{ title: 'Share with a shop' }} />
      <Stack.Screen name="reminder/new" options={{ title: 'New reminder' }} />
      <Stack.Screen name="shops/link" options={{ title: 'Link a shop' }} />
      <Stack.Screen name="shops/access" options={{ title: 'Shop access log' }} />
      <Stack.Screen name="shops/[linkId]/index" options={{ title: 'Shop' }} />
      <Stack.Screen name="shops/[linkId]/purchases" options={{ title: 'Purchases' }} />
      <Stack.Screen name="shops/[linkId]/purchase/[saleId]" options={{ title: 'Receipt' }} />
      <Stack.Screen name="shops/[linkId]/points" options={{ title: 'Points' }} />
      <Stack.Screen name="shops/[linkId]/card" options={{ title: 'Member card' }} />
      <Stack.Screen name="shops/[linkId]/services" options={{ title: 'Services' }} />
      <Stack.Screen name="shops/[linkId]/request-service" options={{ title: 'Ask for a service' }} />
      <Stack.Screen name="shops/[linkId]/quotation/[id]" options={{ title: 'Quotation' }} />
      <Stack.Screen name="shops/[linkId]/report/[id]" options={{ title: 'Service report' }} />
      <Stack.Screen name="aquarium/[id]/compatibility" options={{ title: 'Compatibility' }} />
      <Stack.Screen name="ai/index" options={{ title: 'AI from your shop' }} />
      <Stack.Screen name="ai/identify" options={{ title: 'Identify a fish' }} />
      <Stack.Screen name="ai/identifications" options={{ title: 'Identifications' }} />
      <Stack.Screen name="ai/identification/[id]" options={{ title: 'Identification' }} />
      <Stack.Screen name="ai/care/index" options={{ title: 'Your questions' }} />
      <Stack.Screen name="ai/care/new" options={{ title: 'Ask about care' }} />
      <Stack.Screen name="ai/care/[id]" options={{ title: 'Question' }} />
      <Stack.Screen name="store/[slug]/index" options={{ title: 'Online store' }} />
      <Stack.Screen name="store/[slug]/[kind]/[id]" options={{ title: 'Item' }} />
      <Stack.Screen name="store/[slug]/cart" options={{ title: 'Cart' }} />
      <Stack.Screen name="shop-orders" options={{ title: 'Online orders' }} />
      <Stack.Screen name="shop-order/[id]" options={{ title: 'Order' }} />
    </Stack>
  );
}

export default function RootLayout() {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 15_000 } } }),
  );
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <CartsProvider>
            <StatusBar style="dark" />
            <View style={{ flex: 1, backgroundColor: colors.canvas }}>
              <Gate />
            </View>
          </CartsProvider>
        </AuthProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
