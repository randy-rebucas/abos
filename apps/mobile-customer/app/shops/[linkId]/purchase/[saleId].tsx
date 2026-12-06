import type { PurchaseDetail } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { Stack, useLocalSearchParams } from 'expo-router';
import { Badge, Card, Loading, Muted, Notice, Row, Screen } from '../../../../src/components/ui';
import { api } from '../../../../src/lib/api';
import { errorText } from '../../../../src/lib/client';
import { formatDateTime } from '../../../../src/lib/forms';
import { keys } from '../../../../src/lib/hooks';
import { formatMoney, formatPoints, TENDER_LABELS } from '../../../../src/lib/shop';

/** One receipt: its lines, totals, how it was paid and any returns against it. */
export default function Purchase() {
  const { linkId, saleId } = useLocalSearchParams<{ linkId: string; saleId: string }>();
  const q = useQuery({
    queryKey: keys.purchase(linkId, saleId),
    queryFn: () => api<PurchaseDetail>(`/me/shops/${linkId}/purchases/${saleId}`),
  });
  if (q.isPending) return <Loading />;
  if (q.error) return <Notice text={errorText(q.error)} />;
  const p = q.data;
  const m = (minor: number) => formatMoney(minor, p.currency);

  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      <Stack.Screen options={{ title: p.invoiceNumber }} />
      <Card
        title={m(p.total)}
        right={p.status === 'voided' ? <Badge tone="danger" text="Voided" /> : undefined}
      >
        <Muted>
          {formatDateTime(p.soldAt)} · {p.branchName}
        </Muted>
        {p.status === 'voided' ? <Muted>This sale was voided by the shop; it was not charged.</Muted> : null}
      </Card>

      <Card title="Items">
        {p.lines.map((l) => (
          <Row
            key={l.lineNo}
            title={l.description}
            subtitle={`${l.quantity} × ${m(l.unitPrice)}${l.discount > 0 ? ` · ${m(l.discount)} off` : ''} · ${l.sku}`}
            right={<Muted>{m(l.net)}</Muted>}
          />
        ))}
        <Row title="Subtotal" right={<Muted>{m(p.subtotal)}</Muted>} />
        {p.discountTotal > 0 ? <Row title="Discounts" right={<Muted>−{m(p.discountTotal)}</Muted>} /> : null}
        {p.vatAmount > 0 ? <Row title="VAT included" right={<Muted>{m(p.vatAmount)}</Muted>} /> : null}
        <Row title="Total" right={<Muted>{m(p.total)}</Muted>} />
      </Card>

      {p.payments.length > 0 ? (
        <Card title="Paid with">
          {p.payments.map((pay, i) => (
            <Row key={i} title={TENDER_LABELS[pay.method]} right={<Muted>{m(pay.amount)}</Muted>} />
          ))}
        </Card>
      ) : null}

      {p.pointsEarned > 0 || p.pointsRedeemed > 0 ? (
        <Card title="Points">
          {p.pointsEarned > 0 ? <Muted>Earned {formatPoints(p.pointsEarned)}</Muted> : null}
          {p.pointsRedeemed > 0 ? <Muted>Used {formatPoints(p.pointsRedeemed)}</Muted> : null}
        </Card>
      ) : null}

      {p.returns.map((r) => (
        <Card
          key={r.id}
          title={`Return ${r.returnNumber}`}
          right={<Badge tone="warn" text={m(r.refundTotal)} />}
        >
          <Muted>
            {formatDateTime(r.at)}
            {r.reason ? ` · ${r.reason}` : ''}
          </Muted>
          {r.lines.map((l, i) => (
            <Row
              key={i}
              title={l.description}
              subtitle={`${l.quantity} returned`}
              right={<Muted>{m(l.amount)}</Muted>}
            />
          ))}
        </Card>
      ))}
    </Screen>
  );
}
