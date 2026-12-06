import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Button, Heading, Loading, Muted, Screen } from '../src/components/ui';
import { AuthProvider, useAuth } from '../src/lib/auth';
import { SyncProvider } from '../src/lib/sync';
import { colors } from '../src/theme';

function Gate() {
  const { status, profile, retry } = useAuth();
  const segments = useSegments();
  const router = useRouter();
  const first = segments[0] ?? '';
  const needsShop = status === 'signed_in' && !profile?.tenantId;

  useEffect(() => {
    if (status === 'signed_out' && first !== 'sign-in') router.replace('/sign-in');
    else if (needsShop && first !== 'choose-shop') router.replace('/choose-shop');
    else if (status === 'signed_in' && !needsShop && first === 'sign-in') router.replace('/');
  }, [status, needsShop, first, router]);

  if (status === 'loading') return <Loading label="Starting" />;
  if (status === 'unreachable')
    return (
      <Screen>
        <Heading>No connection</Heading>
        <Muted>
          The app could not reach ABOS. Sign in once with a connection; after that your jobs are kept on this
          device and work can be recorded offline.
        </Muted>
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
      <Stack.Screen name="choose-shop" options={{ title: 'Choose a shop' }} />
      <Stack.Screen name="job/[id]/index" options={{ title: 'Job' }} />
      <Stack.Screen name="job/[id]/complete" options={{ title: 'Complete job' }} />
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
          <SyncProvider>
            <StatusBar style="dark" />
            <View style={{ flex: 1, backgroundColor: colors.canvas }}>
              <Gate />
            </View>
          </SyncProvider>
        </AuthProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
