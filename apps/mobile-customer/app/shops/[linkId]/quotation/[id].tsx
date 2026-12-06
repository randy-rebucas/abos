import type { MyServices } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Alert } from 'react-native';
import {
  Badge,
  Button,
  Card,
  Field,
  Loading,
  Muted,
  Notice,
  Row,
  Screen,
} from '../../../../src/components/ui';
import { api } from '../../../../src/lib/api';
import { ApiError, errorText } from '../../../../src/lib/client';
import { formatDate, formatDateTime } from '../../../../src/lib/forms';
import { keys, useAction } from '../../../../src/lib/hooks';
import {
  findQuotation,
  formatQuantity,
  kindText,
  quotationStatusText,
  quotationTone,
} from '../../../../src/lib/services';
import { formatMoney } from '../../../../src/lib/shop';

const EXPIRED = 'This quotation has expired. Ask the shop for a new one.';

/**
 * A shop's quotation (Milestone 11a): its lines and total, approved or declined here. A quotation
 * past its valid-until date cannot be approved; the shop can send a new one.
 */
export default function Quotation() {
  const { linkId, id } = useLocalSearchParams<{ linkId: string; id: string }>();
  const [note, setNote] = useState('');
  const q = useQuery({
    queryKey: keys.services(linkId),
    queryFn: () => api<MyServices>(`/me/shops/${linkId}/services`),
  });
  const decide = useAction(
    async (approve: boolean) => {
      try {
        return await api<{ status: 'approved' | 'declined' }>(`/me/service-quotations/${id}/decision`, {
          method: 'POST',
          body: { approve, note: note.trim() || null },
        });
      } catch (e) {
        // The shop's list still says "sent" until it is read again; say why and show the new status.
        if (e instanceof ApiError && e.code === 'quotation_expired') {
          void q.refetch();
          throw new Error(EXPIRED);
        }
        throw e;
      }
    },
    [keys.services(linkId), keys.notifications],
  );

  if (q.isPending) return <Loading />;
  if (q.error)
    return (
      <Screen>
        <Notice
          text={
            q.error instanceof ApiError && q.error.code === 'crm_link_required'
              ? 'The shop has to link your customer record first.'
              : errorText(q.error)
          }
        />
      </Screen>
    );
  const found = findQuotation(q.data, id);
  if (!found)
    return (
      <Screen>
        <Notice kind="info" text="This quotation is no longer shown. The shop may have withdrawn it." />
      </Screen>
    );
  const { request, quotation: qt } = found;
  const open = qt.status === 'sent' && decide.error !== EXPIRED;

  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      <Stack.Screen options={{ title: qt.number }} />
      {decide.error && decide.error !== EXPIRED ? <Notice text={decide.error} /> : null}
      <Card
        title={kindText(request.kind)}
        right={<Badge tone={quotationTone(qt.status)} text={quotationStatusText(qt.status)} />}
      >
        <Muted>{request.description}</Muted>
        <Muted>
          {qt.sentAt ? `Sent ${formatDateTime(qt.sentAt)} · ` : ''}valid until {formatDate(qt.validUntil)}
        </Muted>
        {qt.decidedAt ? <Muted>Answered {formatDateTime(qt.decidedAt)}</Muted> : null}
      </Card>
      <Card title="What it includes">
        {qt.lines.map((l, i) => (
          <Row
            key={i}
            title={l.description}
            subtitle={`${formatQuantity(l.quantity)} × ${formatMoney(l.unitPrice, qt.currency)}`}
            right={<Muted>{formatMoney(l.amount, qt.currency)}</Muted>}
          />
        ))}
        <Row title="Total" right={<Badge tone="brand" text={formatMoney(qt.total, qt.currency)} />} />
        <Muted>The shop bills the work at its till once it is done.</Muted>
      </Card>
      {qt.notes ? (
        <Card title="From the shop">
          <Muted>{qt.notes}</Muted>
        </Card>
      ) : null}
      {qt.status === 'expired' || decide.error === EXPIRED ? <Notice kind="info" text={EXPIRED} /> : null}
      {open ? (
        <>
          <Field
            label="Note to the shop (optional)"
            value={note}
            onChangeText={setNote}
            maxLength={500}
            placeholder="For example: mornings suit me best"
          />
          <Button title="Approve" busy={decide.busy} onPress={() => void decide.run(true)} />
          <Button
            title="Decline"
            variant="secondary"
            disabled={decide.busy}
            onPress={() =>
              Alert.alert('Decline this quotation?', 'The shop can send you a new one.', [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Decline', style: 'destructive', onPress: () => void decide.run(false) },
              ])
            }
          />
        </>
      ) : null}
    </Screen>
  );
}
