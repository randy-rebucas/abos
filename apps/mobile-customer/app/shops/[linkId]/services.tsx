import type { MyServices } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Badge, Button, Card, Empty, Loading, Muted, Notice, Row, Screen } from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import { ApiError, errorText } from '../../../src/lib/client';
import { formatDate, formatDateTime } from '../../../src/lib/forms';
import { keys } from '../../../src/lib/hooks';
import {
  jobStatusText,
  kindText,
  quotationStatusText,
  quotationTone,
  requestStatusText,
  requestTone,
  waitingQuotations,
} from '../../../src/lib/services';
import { formatMoney } from '../../../src/lib/shop';

/**
 * Aquarium services at one shop (Milestone 11a): quotations waiting for an answer, upcoming visits,
 * requests with their quotations and visits, and service reports. Needs the shop to have linked
 * the person's customer record.
 */
export default function Services() {
  const { linkId } = useLocalSearchParams<{ linkId: string }>();
  const router = useRouter();
  const q = useQuery({
    queryKey: keys.services(linkId),
    queryFn: () => api<MyServices>(`/me/shops/${linkId}/services`),
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
  });

  if (q.isPending) return <Loading />;
  if (q.error) {
    const code = q.error instanceof ApiError ? q.error.code : null;
    return (
      <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
        <Notice
          kind={code === 'crm_link_required' || code === 'feature_not_in_plan' ? 'info' : 'error'}
          text={
            code === 'crm_link_required'
              ? 'The shop has to link your customer record first. When it asks, approve it on the shop’s page; then you can ask for services here.'
              : code === 'feature_not_in_plan'
                ? 'This shop does not offer aquarium services in the app.'
                : code === 'link_not_active'
                  ? 'Your link with this shop has ended.'
                  : errorText(q.error)
          }
        />
      </Screen>
    );
  }
  const s = q.data;
  const waiting = waitingQuotations(s);
  const nothing = s.requests.length === 0 && s.upcoming.length === 0 && s.reports.length === 0;

  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      <Button title="Ask for a service" onPress={() => router.push(`/shops/${linkId}/request-service`)} />

      {waiting.length > 0 ? (
        <Card title="Waiting for your answer" right={<Badge tone="warn" text={String(waiting.length)} />}>
          {waiting.map(({ request, quotation }) => (
            <Row
              key={quotation.id}
              title={`${quotation.number} · ${formatMoney(quotation.total, quotation.currency)}`}
              subtitle={`${kindText(request.kind)} · valid until ${formatDate(quotation.validUntil)}`}
              onPress={() => router.push(`/shops/${linkId}/quotation/${quotation.id}`)}
            />
          ))}
        </Card>
      ) : null}

      {s.upcoming.length > 0 ? (
        <Card title="Upcoming visits">
          {s.upcoming.map((u) => (
            <Row
              key={u.number}
              title={u.title}
              subtitle={`${formatDateTime(u.scheduledStart)} · ${u.number}`}
            />
          ))}
        </Card>
      ) : null}

      {nothing ? (
        <Empty title="No services yet">
          Ask the shop for a cleaning, a water change, a repair or anything else your aquarium needs.
        </Empty>
      ) : null}

      {s.requests.length > 0 ? (
        <Card title="Your requests">
          {s.requests.map((r) => (
            <Row
              key={r.id}
              title={`${kindText(r.kind)} · ${r.number}`}
              subtitle={[
                r.description,
                `Asked ${formatDate(r.createdAt)}`,
                ...r.quotations.map(
                  (qt) =>
                    `Quotation ${qt.number}: ${formatMoney(qt.total, qt.currency)}, ${quotationStatusText(qt.status).toLowerCase()}`,
                ),
                ...r.jobs.map(
                  (j) =>
                    `Visit ${formatDateTime(j.scheduledStart)}: ${jobStatusText(j.status).toLowerCase()}`,
                ),
              ].join('\n')}
              onPress={
                r.quotations[0]
                  ? () => router.push(`/shops/${linkId}/quotation/${r.quotations[0]!.id}`)
                  : undefined
              }
              right={
                r.quotations[0]?.status === 'sent' ? (
                  <Badge tone={quotationTone('sent')} text="Answer" />
                ) : (
                  <Badge tone={requestTone(r.status)} text={requestStatusText(r.status)} />
                )
              }
            />
          ))}
        </Card>
      ) : null}

      {s.reports.length > 0 ? (
        <Card title="Service reports">
          {s.reports.map((r) => (
            <Row
              key={r.id}
              title={r.title}
              subtitle={`${r.number} · ${formatDate(r.completedAt)}`}
              onPress={() => router.push(`/shops/${linkId}/report/${r.id}`)}
            />
          ))}
        </Card>
      ) : null}
      <Muted>Quotations and reports come from the shop.</Muted>
    </Screen>
  );
}
