import { FULFILMENTS, type MyOrder } from '@abos/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { Badge, Button, Card, Loading, Muted, Notice, Row, Screen } from '../../src/components/ui';
import { api } from '../../src/lib/api';
import { openCheckout } from '../../src/lib/cart';
import { errorText } from '../../src/lib/client';
import { formatDateTime } from '../../src/lib/forms';
import { useAction } from '../../src/lib/hooks';
import { formatQuantity } from '../../src/lib/services';
import { formatMoney } from '../../src/lib/shop';
import { newId, orderHint, orderStatusText, orderTone } from '../../src/lib/store';

/**
 * One online order (Milestone 11c): its tracking, paying it online, and cancelling while the shop
 * allows. Also where PayMongo returns (abos-customer://shop-order/<id>) and where an order
 * notification opens. Whether a payment went through is always read from the API.
 */
export default function ShopOrder() {
  const { id, paid } = useLocalSearchParams<{ id: string; paid?: string }>();
  const qc = useQueryClient();
  const key = ['my-orders', id];
  const order = useQuery({ queryKey: key, queryFn: () => api<MyOrder>(`/me/orders/${id}`) });
  const saved = (o: MyOrder) => {
    qc.setQueryData(key, o);
    void qc.invalidateQueries({ queryKey: ['my-orders'] });
  };
  const refresh = useAction(() => api<MyOrder>(`/me/orders/${id}/refresh`, { method: 'POST' }));
  const cancel = useAction(() => api<MyOrder>(`/me/orders/${id}/cancel`, { method: 'POST' }));
  const pay = useAction((key: string) =>
    api<{ checkoutUrl: string }>(`/me/orders/${id}/pay`, { method: 'POST', idempotencyKey: key }),
  );
  const [payKey, setPayKey] = useState(newId);
  const [backPaid, setBackPaid] = useState(paid === '1');

  async function check() {
    const r = await refresh.run();
    if (r) saved(r.value);
  }
  // Back from PayMongo: ask the API to read the checkout once.
  const asked = useRef(false);
  useEffect(() => {
    if (backPaid && !asked.current) {
      asked.current = true;
      void check();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backPaid]);

  async function payNow() {
    const r = await pay.run(payKey);
    if (!r) return;
    setPayKey(newId());
    const back = await openCheckout(r.value.checkoutUrl, id);
    asked.current = false;
    setBackPaid(back.paid);
    if (!back.paid) await check();
  }

  if (order.isPending) return <Loading />;
  if (order.error) return <Notice text={errorText(order.error)} />;
  const o = order.data;
  const money = (v: number) => formatMoney(v, o.currency);
  const hint = orderHint(o);
  const waiting = o.status === 'awaiting_payment';
  const error = refresh.error ?? cancel.error ?? pay.error;

  return (
    <Screen refreshing={order.isRefetching} onRefresh={() => void order.refetch()}>
      <Stack.Screen options={{ title: `Order ${o.number}` }} />
      {error ? <Notice text={error} /> : null}
      <Card title={o.shop.name} right={<Badge tone={orderTone(o.status)} text={orderStatusText(o.status)} />}>
        <Muted>
          {[o.number, FULFILMENTS[o.fulfilment], o.branch.name, o.business ? `for ${o.business}` : null]
            .filter(Boolean)
            .join(' · ')}
        </Muted>
        {hint ? <Muted>{hint}</Muted> : null}
        {o.holdUntil && (waiting || o.status === 'submitted') ? (
          <Muted>Your items are held until {formatDateTime(o.holdUntil)}.</Muted>
        ) : null}
      </Card>
      {refresh.busy ? <Loading label="Checking your payment" /> : null}
      {backPaid && !refresh.busy && waiting ? (
        <Notice
          kind="info"
          text="We have not received your payment yet. If you paid, it can take a minute: check again below."
        />
      ) : null}
      {backPaid && o.paymentStatus === 'paid' ? (
        <Notice kind="success" text="Thank you, your payment was received." />
      ) : null}
      {waiting ? (
        <Card title={`Pay ${money(o.total)}`}>
          <Button title="Pay now" busy={pay.busy} onPress={() => void payNow()} />
          <Button title="I have paid" variant="secondary" busy={refresh.busy} onPress={() => void check()} />
        </Card>
      ) : null}

      <Card title="Items">
        {o.lines.map((l) => (
          <Row
            key={l.id}
            title={`${l.description} × ${formatQuantity(l.quantity)}`}
            subtitle={
              l.orderedQuantity !== l.quantity
                ? `You ordered ${formatQuantity(l.orderedQuantity)}`
                : undefined
            }
            right={<Muted>{money(l.lineTotal)}</Muted>}
          />
        ))}
        <Row title="Total" right={<Muted>{money(o.total)}</Muted>} />
        <Muted>
          {o.paymentMode === 'account'
            ? `Charged to ${o.business ?? 'the business'}'s account when you collect it.`
            : o.paymentStatus === 'paid'
              ? 'Paid online.'
              : o.paymentMode === 'at_pickup'
                ? 'Pay at pickup.'
                : 'To pay online.'}
        </Muted>
      </Card>

      <Card title="Tracking">
        {o.events.map((e, i) => (
          <Row
            key={i}
            title={orderStatusText(e.status)}
            subtitle={[formatDateTime(e.at), e.note].filter(Boolean).join(' · ')}
          />
        ))}
        {o.trackingNote ? <Muted>{o.trackingNote}</Muted> : null}
      </Card>

      {o.cancellable ? (
        <Button
          title="Cancel order"
          variant="danger"
          busy={cancel.busy}
          onPress={() =>
            Alert.alert(`Cancel order ${o.number}?`, 'Its items go back on sale.', [
              { text: 'Keep it', style: 'cancel' },
              {
                text: 'Cancel order',
                style: 'destructive',
                onPress: async () => {
                  const r = await cancel.run();
                  if (r) saved(r.value);
                },
              },
            ])
          }
        />
      ) : null}
    </Screen>
  );
}
