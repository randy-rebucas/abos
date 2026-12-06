import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert } from 'react-native';
import { Button, Card, Muted, Notice, Row, Screen } from '../../src/components/ui';
import { API_URL } from '../../src/lib/api';
import { useAuth } from '../../src/lib/auth';
import { errorText } from '../../src/lib/client';
import { useSync } from '../../src/lib/sync';

export default function Settings() {
  const router = useRouter();
  const { profile, online, signOut } = useAuth();
  const { pack, clearForSignOut, syncNow, unsentCount } = useSync();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shop = profile?.shops.find((s) => s.tenantId === profile.tenantId);

  async function finish() {
    setBusy(true);
    setError(null);
    try {
      clearForSignOut();
      await signOut();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function confirmSignOut() {
    await syncNow();
    const waiting = profile ? unsentCount(profile.userId) : 0;
    if (waiting === 0) {
      Alert.alert('Sign out?', 'The jobs downloaded to this device are removed.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Sign out', onPress: () => void finish() },
      ]);
      return;
    }
    Alert.alert(
      'Unsent work on this device',
      `${waiting} item(s) have not reached the server. Signing out drops them and the work is lost. Connect and sync first if you can.`,
      [
        { text: 'Keep me signed in', style: 'cancel' },
        { text: 'Drop and sign out', style: 'destructive', onPress: () => void finish() },
      ],
    );
  }

  return (
    <Screen>
      <Card title="Account">
        <Row title={profile?.name ?? ''} subtitle={profile?.email} />
        <Row
          title={shop?.name ?? 'No shop chosen'}
          subtitle={(profile?.shops.length ?? 0) > 1 ? 'Tap to change shop' : 'Shop'}
          onPress={(profile?.shops.length ?? 0) > 1 ? () => router.push('/choose-shop') : undefined}
        />
      </Card>
      <Card title="Connection">
        <Row title="Server" subtitle={API_URL} />
        <Row title="Status" subtitle={online ? 'Online' : 'Working offline'} />
        {pack ? (
          <Row
            title="Jobs on this device"
            subtitle={`${pack.jobs.length}, downloaded ${new Date(pack.generatedAt).toLocaleString()}`}
          />
        ) : null}
        <Muted>The server address is set when the app is built (EXPO_PUBLIC_API_URL).</Muted>
      </Card>
      {error ? <Notice text={error} /> : null}
      <Button title="Sign out" variant="danger" busy={busy} onPress={() => void confirmSignOut()} />
    </Screen>
  );
}
