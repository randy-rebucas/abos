import { useRouter } from 'expo-router';
import { Alert } from 'react-native';
import { Button, Card, Empty, Heading, Muted, Row, Screen } from '../src/components/ui';
import { useAuth } from '../src/lib/auth';
import { useSync } from '../src/lib/sync';
import { unsent } from '../src/lib/outbox';

/** The shop whose jobs this device works on; every request carries it as X-Tenant-Id. */
export default function ChooseShop() {
  const { profile, chooseShop, signOut } = useAuth();
  const { outbox } = useSync();
  const router = useRouter();
  const shops = profile?.shops ?? [];
  const choose = (tenantId: string) => {
    chooseShop(tenantId);
    router.replace('/');
  };

  function pick(tenantId: string) {
    const waiting = profile
      ? unsent(outbox).filter((i) => i.userId === profile.userId && i.tenantId !== tenantId)
      : [];
    if (waiting.length > 0)
      Alert.alert(
        'Work waits for another shop',
        `${waiting.length} item(s) recorded for another shop have not been sent yet. They stay on this device and are sent when you switch back to that shop.`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Switch', onPress: () => choose(tenantId) },
        ],
      );
    else choose(tenantId);
  }

  return (
    <Screen>
      <Heading>Which shop are you working for?</Heading>
      <Muted>
        Your jobs, stock and records belong to the shop you choose. You can change it in Settings.
      </Muted>
      {shops.length === 0 ? (
        <Card>
          <Empty title="No shop yet">
            This account is not a member of any active shop. Ask the shop owner to invite you, then sign in
            again.
          </Empty>
          <Button title="Sign out" variant="secondary" onPress={() => void signOut()} />
        </Card>
      ) : (
        <Card>
          {shops.map((s) => (
            <Row
              key={s.tenantId}
              title={s.name}
              subtitle={s.tenantId === profile?.tenantId ? 'Current shop' : undefined}
              onPress={() => pick(s.tenantId)}
            />
          ))}
        </Card>
      )}
    </Screen>
  );
}
