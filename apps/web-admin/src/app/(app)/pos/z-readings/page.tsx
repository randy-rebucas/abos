'use client';

import type { ZReading } from '@abos/contracts';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  Alert,
  Button,
  Card,
  EmptyState,
  Field,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { posErrorMessage, usePosAccess, useTerminals } from '@/lib/pos';
import { useIdempotencyKey } from '@/lib/queries';

export default function ZReadingsPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const access = usePosAccess();
  const terminals = useTerminals();
  const [terminalId, setTerminalId] = useState('');
  const list = useInfiniteQuery({
    queryKey: ['z-readings', tenantId, terminalId],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: ZReading[]; nextCursor: string | null }>('/pos/z-readings', {
        query: { terminalId: terminalId || undefined, cursor: pageParam, limit: 50 },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: access.read,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  if (!access.read) return <Alert>Your role does not include Z readings (pos.read).</Alert>;
  return (
    <>
      <PageHeader
        title="Z readings"
        description="The end-of-day reading of each terminal. Once posted it never changes, and its grand total carries into the next one."
      />
      <div className="space-y-6">
        {access.zReading && <PostZReading />}
        <Card>
          <div className="mb-4">
            <Select
              aria-label="Terminal"
              value={terminalId}
              onChange={(e) => setTerminalId(e.target.value)}
              className="w-60"
            >
              <option value="">All terminals</option>
              {terminals.data?.items.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.code} · {t.name}
                </option>
              ))}
            </Select>
          </div>
          {list.isError ? (
            <Alert>{errorMessage(list.error)}</Alert>
          ) : list.isLoading ? (
            <Loading />
          ) : items.length === 0 ? (
            <EmptyState title="No Z readings yet" />
          ) : (
            <>
              <Table
                head={[
                  'Z no.',
                  'Terminal',
                  'Business date',
                  'Invoices',
                  'Net sales',
                  'Grand total',
                  'Posted',
                ]}
              >
                {items.map((z) => (
                  <tr key={z.id} className="hover:bg-canvas">
                    <Td>
                      <Link
                        href={`/pos/z-readings/${z.id}`}
                        className="font-mono text-xs font-medium text-brand-700 hover:underline"
                      >
                        {z.zNumber}
                      </Link>
                    </Td>
                    <Td className="font-mono text-xs">{z.terminalCode}</Td>
                    <Td>{formatDate(z.businessDate)}</Td>
                    <Td>{z.salesCount}</Td>
                    <Td className="whitespace-nowrap">{formatMoney(z.netSales, z.currency)}</Td>
                    <Td className="whitespace-nowrap">{formatMoney(z.closingGrandTotal, z.currency)}</Td>
                    <Td className="whitespace-nowrap text-xs">
                      {formatDateTime(z.createdAt)}
                      <span className="block text-ink-muted">{z.createdByName}</span>
                    </Td>
                  </tr>
                ))}
              </Table>
              {list.hasNextPage && (
                <div className="mt-4">
                  <Button
                    variant="secondary"
                    onClick={() => list.fetchNextPage()}
                    busy={list.isFetchingNextPage}
                  >
                    Load more
                  </Button>
                </div>
              )}
            </>
          )}
        </Card>
      </div>
    </>
  );
}

function PostZReading() {
  const tenantId = useAuth().tenant?.tenant.id;
  const qc = useQueryClient();
  const router = useRouter();
  const terminals = useTerminals();
  const active = terminals.data?.items.filter((t) => t.status === 'active') ?? [];
  const [terminalId, setTerminalId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [key, renewKey] = useIdempotencyKey();
  const chosen = active.find((t) => t.id === terminalId);
  const post = useMutation({
    mutationFn: () => {
      if (!chosen) throw new Error('Choose a terminal.');
      return api<ZReading>('/pos/z-readings', {
        method: 'POST',
        idempotencyKey: key,
        body: { terminalId: chosen.id },
      });
    },
    onSuccess: (z) => {
      renewKey();
      void qc.invalidateQueries({ queryKey: ['z-readings', tenantId] });
      void qc.invalidateQueries({ queryKey: ['pos-terminals', tenantId] });
      router.push(`/pos/z-readings/${z.id}`);
    },
    onError: (e) => setError(posErrorMessage(e)),
  });
  return (
    <Card
      title="Post a Z reading"
      description="At the end of the business day, after every cash session on the terminal is closed. It cannot be undone."
    >
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          if (
            chosen &&
            confirm(
              `Post Z reading ${chosen.lastZNo + 1} for ${chosen.code}? It cannot be changed afterwards.`,
            )
          )
            post.mutate();
        }}
      >
        <Field label="Terminal">
          <Select
            value={terminalId}
            onChange={(e) => setTerminalId(e.target.value)}
            className="w-72"
            required
          >
            <option value="">Choose a terminal</option>
            {active.map((t) => (
              <option key={t.id} value={t.id}>
                {t.code} · {t.name}
                {t.openSessionId ? ' (session open)' : ''}
              </option>
            ))}
          </Select>
        </Field>
        <Button type="submit" busy={post.isPending} disabled={!chosen}>
          Post Z reading
        </Button>
      </form>
      {chosen?.openSessionId && (
        <div className="mt-4">
          <Alert kind="info">
            {chosen.code} has an open cash session. Close it first:{' '}
            <Link href={`/pos/sessions/${chosen.openSessionId}`} className="font-medium underline">
              open the session
            </Link>
            .
          </Alert>
        </div>
      )}
      {error && (
        <div className="mt-4">
          <Alert>{error}</Alert>
        </div>
      )}
    </Card>
  );
}
