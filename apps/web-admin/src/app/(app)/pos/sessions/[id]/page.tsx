'use client';

import type { CashSession, XReading } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { XReadingFigures } from '@/components/reading-figures';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  BackLink,
  Button,
  Card,
  EmptyState,
  Facts,
  Field,
  Input,
  Loading,
  PageHeader,
  Table,
  Td,
  Textarea,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatMoney, parseMoney } from '@/lib/format';
import { posErrorMessage, usePosAccess } from '@/lib/pos';
import { useIdempotencyKey } from '@/lib/queries';

export default function CashSessionPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const access = usePosAccess();
  const qc = useQueryClient();
  const session = useQuery({
    queryKey: ['cash-session', tenantId, id],
    queryFn: () => api<CashSession>(`/cash-sessions/${id}`),
  });
  const reading = useQuery({
    queryKey: ['x-reading', tenantId, id],
    queryFn: () => api<XReading>(`/cash-sessions/${id}/x-reading`),
  });

  if (session.isLoading) return <Loading />;
  if (session.isError || !session.data) return <Alert>{errorMessage(session.error)}</Alert>;
  const s = session.data;
  const money = (v: number | null) => formatMoney(v, s.currency);

  return (
    <>
      <BackLink href="/pos/sessions">Cash sessions</BackLink>
      <PageHeader
        title={`Cash session ${s.number}`}
        description={`Terminal ${s.terminalCode}`}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge status={s.status} />
            <Link href={`/pos/sales?session=${s.id}`}>
              <Button variant="secondary">Sales in this session</Button>
            </Link>
            {s.status === 'open' && access.sell && (
              <Link href={`/pos/sell?terminal=${s.terminalId}`}>
                <Button>Go to the till</Button>
              </Link>
            )}
          </div>
        }
      />
      <div className="space-y-6">
        <Card>
          <Facts
            items={[
              ['Opened', `${formatDateTime(s.openedAt)} · ${s.openedByName ?? '—'}`],
              ['Closed', s.closedAt ? `${formatDateTime(s.closedAt)} · ${s.closedByName ?? '—'}` : '—'],
              ['Opening float', money(s.openingFloat)],
              [
                s.status === 'open' ? 'Expected cash now' : 'Expected cash',
                money(s.expectedCash ?? s.expectedCashNow),
              ],
              ['Counted cash', money(s.countedCash)],
              [
                'Over / short',
                s.countedCash !== null && s.expectedCash !== null
                  ? money(s.countedCash - s.expectedCash)
                  : '—',
              ],
            ]}
          />
          {s.note && <p className="mt-4 whitespace-pre-line text-sm text-ink-muted">{s.note}</p>}
        </Card>
        <Card title="Pay-ins and pay-outs">
          {s.movements.length === 0 ? (
            <EmptyState title="None recorded" />
          ) : (
            <Table head={['When', 'Kind', 'Amount', 'Reason', 'By']}>
              {s.movements.map((m) => (
                <tr key={m.id}>
                  <Td className="whitespace-nowrap text-xs">{formatDateTime(m.createdAt)}</Td>
                  <Td>{m.kind === 'pay_in' ? 'Pay-in' : 'Pay-out'}</Td>
                  <Td className="whitespace-nowrap">{money(m.amount)}</Td>
                  <Td>{m.reason}</Td>
                  <Td className="text-xs">{m.createdByName ?? '—'}</Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
        <Card
          title="X reading"
          description={
            s.status === 'open'
              ? 'The totals so far. Taking an X reading changes nothing.'
              : 'The totals of the session.'
          }
        >
          {reading.isLoading ? (
            <Loading />
          ) : reading.isError || !reading.data ? (
            <Alert>{errorMessage(reading.error)}</Alert>
          ) : (
            <>
              <XReadingFigures reading={reading.data} />
              <p className="mt-4 text-xs text-ink-muted">
                Generated {formatDateTime(reading.data.generatedAt)}
              </p>
            </>
          )}
        </Card>
        {s.status === 'open' && access.sell && (
          <CloseForm
            session={s}
            onClosed={(updated) => {
              qc.setQueryData(['cash-session', tenantId, id], updated);
              void qc.invalidateQueries({ queryKey: ['x-reading', tenantId, id] });
              void qc.invalidateQueries({ queryKey: ['cash-sessions', tenantId] });
              void qc.invalidateQueries({ queryKey: ['pos-terminals', tenantId] });
              void qc.invalidateQueries({ queryKey: ['pos-terminal', tenantId, s.terminalId] });
            }}
          />
        )}
      </div>
    </>
  );
}

function CloseForm({ session: s, onClosed }: { session: CashSession; onClosed: (s: CashSession) => void }) {
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key, renewKey] = useIdempotencyKey();
  const close = useMutation({
    mutationFn: () => {
      const v = parseMoney(counted);
      if (v === null) throw new Error('Enter the cash counted in the drawer.');
      return api<CashSession>(`/cash-sessions/${s.id}/close`, {
        method: 'POST',
        idempotencyKey: key,
        body: { countedCash: v, note: note.trim() || null },
      });
    },
    onSuccess: (updated) => {
      renewKey();
      onClosed(updated);
    },
    onError: (e) => setError(posErrorMessage(e)),
  });
  return (
    <Card
      title="Close the session"
      description="Count the cash in the drawer. The difference from the expected cash is recorded."
    >
      <form
        className="grid gap-4 sm:grid-cols-[auto_1fr]"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          close.mutate();
        }}
      >
        <Field label="Cash counted" hint={`Expected now: ${formatMoney(s.expectedCashNow, s.currency)}`}>
          <Input
            inputMode="decimal"
            value={counted}
            onChange={(e) => setCounted(e.target.value)}
            className="w-44 text-right"
          />
        </Field>
        <Field label="Note (optional)">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500} />
        </Field>
        <div>
          <Button type="submit" variant="danger" busy={close.isPending}>
            Close session
          </Button>
        </div>
      </form>
      {error && (
        <div className="mt-4">
          <Alert>{error}</Alert>
        </div>
      )}
    </Card>
  );
}
