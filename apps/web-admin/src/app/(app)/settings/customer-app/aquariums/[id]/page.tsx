'use client';

import {
  EQUIPMENT_KINDS,
  INHABITANT_KINDS,
  MAINTENANCE_TASKS,
  type SharedAquariumView,
  WATER_PARAMETERS,
} from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import {
  Alert,
  BackLink,
  Badge,
  Card,
  EmptyState,
  Facts,
  Loading,
  PageHeader,
  Table,
  Td,
} from '@/components/ui';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { EVALUATION_LABELS, EVALUATION_TONES, formatParam, formatRange } from '@/lib/care';
import { formatDate, formatDateTime } from '@/lib/format';

const WATER_LABELS = { freshwater: 'Freshwater', brackish: 'Brackish', marine: 'Marine' } as const;

/**
 * A customer's aquarium shared with the shop (Milestone 10b, ADR-036): read-only. The customer owns
 * it and can stop sharing at any time; each opening of this page is logged where they see it.
 */
export default function SharedAquariumPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const allowed = auth.has('customer_aquariums') && auth.can('customer_aquariums.read');
  const q = useQuery({
    queryKey: ['shared-aquarium', tenantId, id],
    queryFn: () => api<SharedAquariumView>(`/customer-app/aquariums/${id}`),
    enabled: allowed,
    retry: false,
    // Every opening is logged for the customer: do not refetch in the background.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

  const back = <BackLink href="/settings/customer-app">Customer app</BackLink>;
  if (!allowed)
    return (
      <>
        {back}
        <PageHeader title="Shared aquarium" />
        <Alert kind="info">You do not have access to customers&apos; shared aquariums.</Alert>
      </>
    );
  if (q.isLoading)
    return (
      <>
        {back}
        <Loading />
      </>
    );
  if (q.isError)
    return (
      <>
        {back}
        <PageHeader title="Shared aquarium" />
        {q.error instanceof ApiError && q.error.code === 'not_found' ? (
          <Alert kind="info">
            This aquarium is no longer shared with your shop. The customer may have stopped sharing it or
            ended the link.
          </Alert>
        ) : (
          <Alert>{errorMessage(q.error)}</Alert>
        )}
      </>
    );
  const a = q.data!;
  const living = a.inhabitants.filter((i) => i.removedOn === null);
  const water = a.water.filter((w) => w.range !== null || w.latest !== null);
  return (
    <>
      {back}
      <PageHeader title={a.name} description={`Shared by ${a.owner.name}`} />
      <Alert kind="info">
        {a.owner.name} shared this aquarium with your shop. It is read-only: you cannot change it, and each
        time someone here opens it, {a.owner.name} sees it in the app.
      </Alert>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card title="Aquarium">
          <Facts
            items={[
              ['Water', WATER_LABELS[a.waterType]],
              ['Volume', a.volumeLiters === null ? 'Not recorded' : `${a.volumeLiters} L`],
              [
                'Size',
                a.lengthCm || a.widthCm || a.heightCm
                  ? [a.lengthCm, a.widthCm, a.heightCm].map((v) => (v === null ? '?' : v)).join(' × ') + ' cm'
                  : 'Not recorded',
              ],
              ['Set up', a.setUpOn ? formatDate(a.setUpOn) : 'Not recorded'],
              ['Last test', a.lastTestAt ? formatDateTime(a.lastTestAt) : 'None'],
              ['Notes', a.notes ?? '—'],
            ]}
          />
        </Card>
        <Card title="Equipment">
          {a.equipment.length === 0 ? (
            <EmptyState title="No equipment recorded" />
          ) : (
            <ul className="divide-y divide-line text-sm">
              {a.equipment.map((e) => (
                <li key={e.id} className="py-2">
                  <span className="font-medium">{e.name}</span>{' '}
                  <span className="text-ink-muted">{EQUIPMENT_KINDS[e.kind]}</span>
                  {e.installedOn && (
                    <span className="text-ink-muted"> · since {formatDate(e.installedOn)}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="mt-6 space-y-6">
        <Card title="Livestock and plants">
          {living.length === 0 ? (
            <EmptyState title="Nothing recorded in this aquarium" />
          ) : (
            <Table head={['Name', 'Kind', 'Species', 'Count', 'Added']}>
              {living.map((i) => (
                <tr key={i.id}>
                  <Td>{i.name}</Td>
                  <Td>{INHABITANT_KINDS[i.kind]}</Td>
                  <Td>
                    {i.species ? (
                      <span className="italic">{i.species.scientificName}</span>
                    ) : (
                      <span className="text-ink-muted">No published species</span>
                    )}
                  </Td>
                  <Td className="tabular-nums">{i.count}</Td>
                  <Td>{i.addedOn ? formatDate(i.addedOn) : '—'}</Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>

        <Card
          title="Water"
          description="Ranges come from the published facts of the species in it; nothing is invented. A value without a range has no reference."
        >
          {water.length === 0 ? (
            <EmptyState title="No ranges or results yet" />
          ) : (
            <Table head={['Parameter', 'Range', 'Latest', '']}>
              {water.map((w) => (
                <tr key={w.parameter}>
                  <Td>{w.name}</Td>
                  <Td>
                    {w.range ? (
                      formatRange(w.parameter, w.range)
                    ) : (
                      <span className="text-ink-muted">
                        {w.conflict ? 'The species need different water' : 'No reference range'}
                      </span>
                    )}
                  </Td>
                  <Td>
                    {w.latest ? (
                      <>
                        {formatParam(w.parameter, w.latest.value)}{' '}
                        <span className="text-xs text-ink-muted">{formatDateTime(w.latest.measuredAt)}</span>
                      </>
                    ) : (
                      <span className="text-ink-muted">Not tested</span>
                    )}
                  </Td>
                  <Td>
                    {w.latest && (
                      <Badge tone={EVALUATION_TONES[w.latest.evaluation]}>
                        {EVALUATION_LABELS[w.latest.evaluation]}
                      </Badge>
                    )}
                  </Td>
                </tr>
              ))}
            </Table>
          )}
          {a.withoutKnowledge.length > 0 && (
            <p className="mt-3 text-xs text-ink-muted">
              No published species, so no ranges from: {a.withoutKnowledge.map((w) => w.name).join(', ')}.
            </p>
          )}
        </Card>

        <div className="grid gap-6 lg:grid-cols-2">
          <Card title="Recent water tests">
            {a.recentTests.length === 0 ? (
              <EmptyState title="No tests recorded" />
            ) : (
              <ul className="divide-y divide-line text-sm">
                {a.recentTests.map((t) => (
                  <li key={t.id} className="py-2">
                    <p className="font-medium">{formatDateTime(t.measuredAt)}</p>
                    <p className="mt-1 flex flex-wrap gap-1.5">
                      {t.values.map((v) => (
                        <Badge key={v.parameter} tone={EVALUATION_TONES[v.evaluation]}>
                          {WATER_PARAMETERS[v.parameter].name} {formatParam(v.parameter, v.value)}
                        </Badge>
                      ))}
                    </p>
                    {t.notes && <p className="mt-1 text-ink-muted">{t.notes}</p>}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Recent maintenance">
            {a.recentMaintenance.length === 0 ? (
              <EmptyState title="No maintenance recorded" />
            ) : (
              <ul className="divide-y divide-line text-sm">
                {a.recentMaintenance.map((m) => (
                  <li key={m.id} className="py-2">
                    <span className="font-medium">{MAINTENANCE_TASKS[m.task]}</span>{' '}
                    <span className="text-ink-muted">{formatDateTime(m.doneAt)}</span>
                    {m.notes && <p className="text-ink-muted">{m.notes}</p>}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
