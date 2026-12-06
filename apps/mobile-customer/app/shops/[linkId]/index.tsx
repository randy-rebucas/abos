import type { CrmDecisionResult } from '@abos/contracts';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { Alert } from 'react-native';
import { useShops } from '../../../src/components/ai-shop';
import { Badge, Button, Card, Loading, Muted, Notice, Row, Screen } from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import { errorText } from '../../../src/lib/client';
import { formatDate } from '../../../src/lib/forms';
import { keys, useAction } from '../../../src/lib/hooks';
import { aiAllowanceText, aiReasonText } from '../../../src/lib/shop';

/**
 * One linked shop: its request to link the person's customer record (approve or decline), and once
 * linked, purchases, points, the member card and aquarium services. Opened from the Shops tab and from an inbox notice.
 */
export default function ShopDetail() {
  const { linkId } = useLocalSearchParams<{ linkId: string }>();
  const router = useRouter();
  const q = useShops();
  const decide = useAction(
    (crmId: string, accept: boolean) =>
      api<CrmDecisionResult>(`/me/crm-links/${crmId}/decision`, { method: 'POST', body: { accept } }),
    [keys.shops],
  );
  const unlink = useAction(
    (crmId: string) => api(`/me/crm-links/${crmId}`, { method: 'DELETE' }),
    [keys.shops],
  );

  if (q.isPending) return <Loading />;
  if (q.error) return <Notice text={errorText(q.error)} />;
  const link = q.data.items.find((l) => l.id === linkId);
  if (!link)
    return (
      <Screen>
        <Notice text="This shop link was not found. It may have ended." />
      </Screen>
    );
  const crm = link.crm;
  const active = link.status === 'active';
  const allowance = aiAllowanceText(link.ai);

  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      <Stack.Screen options={{ title: link.shop.name }} />
      {decide.error || unlink.error ? <Notice text={(decide.error ?? unlink.error)!} /> : null}
      {!active ? <Notice kind="info" text="Your link with this shop has ended." /> : null}

      {active && crm?.status === 'proposed' ? (
        <Card title="Link your customer record?" right={<Badge tone="warn" text="Waiting for you" />}>
          <Muted>
            {link.shop.name} says you are its customer {crm.customerName} ({crm.customerCode}). If you
            approve, the app shows your purchases, returns and points at this shop, and gives you a member
            card for the till. You can unlink it at any time.
          </Muted>
          <Muted>Asked {formatDate(crm.proposedAt)}</Muted>
          <Button title="Approve" busy={decide.busy} onPress={() => void decide.run(crm.id, true)} />
          <Button
            title="Decline"
            variant="secondary"
            disabled={decide.busy}
            onPress={() =>
              Alert.alert('Decline this record?', 'The shop can ask again if the record was wrong.', [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Decline', style: 'destructive', onPress: () => void decide.run(crm.id, false) },
              ])
            }
          />
        </Card>
      ) : null}

      {active && crm?.status === 'linked' ? (
        <>
          <Card title="Your record" right={<Badge tone="brand" text="Linked" />}>
            <Muted>
              {crm.customerName} ({crm.customerCode})
              {crm.decidedAt ? ` · linked ${formatDate(crm.decidedAt)}` : ''}
            </Muted>
            <Row
              title="Purchases"
              subtitle="Receipts and returns at this shop"
              onPress={() => router.push(`/shops/${link.id}/purchases`)}
            />
            <Row
              title="Points"
              subtitle="Balance and history"
              onPress={() => router.push(`/shops/${link.id}/points`)}
            />
            <Row
              title="Member card"
              subtitle="Show it at the till"
              onPress={() => router.push(`/shops/${link.id}/card`)}
            />
            <Row
              title="Services"
              subtitle="Ask for a visit, answer quotations, read service reports"
              onPress={() => router.push(`/shops/${link.id}/services`)}
            />
          </Card>
          <Button
            title="Unlink my record"
            variant="danger"
            busy={unlink.busy}
            onPress={() =>
              Alert.alert(
                'Unlink your customer record?',
                'The app stops showing your purchases, points and member card from this shop. Your aquarium link and shares stay as they are.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Unlink', style: 'destructive', onPress: () => void unlink.run(crm.id) },
                ],
              )
            }
          />
        </>
      ) : null}

      {active && !crm ? (
        <Card title="Purchases, points and services">
          <Muted>
            When {link.shop.name} links your customer record, you approve it here and then see your purchases,
            points and member card, and can ask the shop for aquarium services.
          </Muted>
        </Card>
      ) : null}

      {active ? (
        <Card title="AI in the app">
          <Muted>
            {link.ai.available ? `${link.shop.name} offers AI in the app.` : aiReasonText(link.ai.reason)}
          </Muted>
          {link.ai.available && allowance ? <Muted>{allowance}</Muted> : null}
          {link.ai.available ? (
            <Button title="Identify or ask" variant="secondary" onPress={() => router.push('/ai')} />
          ) : (
            <Muted>The compatibility check on an aquarium stays free.</Muted>
          )}
        </Card>
      ) : null}
    </Screen>
  );
}
