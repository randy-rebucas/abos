import type { MemberCard } from '@abos/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack, useLocalSearchParams } from 'expo-router';
import { Alert, Text, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { Button, Card, Loading, Muted, Notice, Screen } from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import { errorText } from '../../../src/lib/client';
import { keys, useAction } from '../../../src/lib/hooks';
import { colors, space } from '../../../src/theme';

/** The member card the cashier scans (or types) to put the person's record on a sale. */
export default function MemberCardScreen() {
  const { linkId } = useLocalSearchParams<{ linkId: string }>();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: keys.memberCard(linkId),
    queryFn: () => api<MemberCard>(`/me/shops/${linkId}/member-card`),
  });
  const replace = useAction(async () => {
    const card = await api<MemberCard>(`/me/shops/${linkId}/member-card`, { method: 'POST' });
    qc.setQueryData(keys.memberCard(linkId), card);
    return card;
  });

  if (q.isPending) return <Loading />;
  if (q.error) return <Notice text={errorText(q.error)} />;
  const c = q.data;

  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      <Stack.Screen options={{ title: c.shop.name }} />
      <Card title="Member card">
        <View
          style={{ alignItems: 'center', gap: space.md, paddingVertical: space.md }}
          accessible
          accessibilityLabel={`Member code ${c.code}`}
        >
          <View style={{ padding: space.md, backgroundColor: colors.surface }}>
            <QRCode value={c.qr} size={220} color={colors.ink} backgroundColor={colors.surface} />
          </View>
          <Text
            selectable
            style={{
              fontSize: 24,
              fontWeight: '700',
              letterSpacing: 1,
              color: colors.ink,
              fontVariant: ['tabular-nums'],
            }}
          >
            {c.code}
          </Text>
          <Muted>
            {c.customerName} ({c.customerCode})
          </Muted>
        </View>
        <Muted>
          Show this at the till. The cashier scans the code or types it to add your purchase to your record.
        </Muted>
      </Card>
      {replace.error ? <Notice text={replace.error} /> : null}
      <Button
        title="Replace code"
        variant="secondary"
        busy={replace.busy}
        onPress={() =>
          Alert.alert(
            'Replace your member code?',
            'Use this if someone else has seen or copied your code. The old code stops working at once.',
            [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Replace', style: 'destructive', onPress: () => void replace.run() },
            ],
          )
        }
      />
    </Screen>
  );
}
