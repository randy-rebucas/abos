'use client';

import { type ProposalView, proposalStatus } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { PROPOSAL_STATUS } from '@/lib/ai';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';

/**
 * The proposals inbox (ADR-010): what AI suggested, waiting for a person. Confirming runs the owning
 * module with the confirmer's own permission; nothing changes until someone confirms.
 */
export default function ProposalsPage() {
  const tenantId = useAuth().tenant?.tenant.id;
  const [status, setStatus] = useState<ProposalView['status'] | ''>('pending');
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const list = useQuery({
    queryKey: ['ai-proposals', tenantId, status, cursor],
    queryFn: () =>
      api<{ items: ProposalView[]; nextCursor: string | null }>('/ai/proposals', {
        query: { status: status || undefined, cursor },
      }),
  });
  const items = list.data?.items ?? [];

  return (
    <>
      <PageHeader
        title="AI proposals"
        description="Actions AI suggested. Nothing happens until a person with the right permission confirms; pending proposals expire after 14 days."
        actions={
          <Select
            aria-label="Status"
            value={status}
            onChange={(e) => {
              setCursor(undefined);
              setStatus(e.target.value as ProposalView['status'] | '');
            }}
            className="w-48"
          >
            <option value="">All</option>
            {proposalStatus.options.map((s) => (
              <option key={s} value={s}>
                {PROPOSAL_STATUS[s].label}
              </option>
            ))}
          </Select>
        }
      />
      <Card>
        {list.isLoading ? (
          <Loading />
        ) : list.isError ? (
          <Alert>{errorMessage(list.error)}</Alert>
        ) : items.length === 0 ? (
          <EmptyState title={status === 'pending' ? 'Nothing waiting for review' : 'No proposals'}>
            AI features that suggest actions put them here for a person to confirm or reject.
          </EmptyState>
        ) : (
          <>
            <Table head={['Number', 'Proposal', 'Kind', 'Status', 'Created']}>
              {items.map((p) => (
                <tr key={p.id}>
                  <Td>
                    <Link
                      href={`/ai/proposals/${p.id}`}
                      className="font-medium text-brand-700 hover:underline"
                    >
                      {p.number}
                    </Link>
                  </Td>
                  <Td>{p.summary}</Td>
                  <Td>{p.kindName}</Td>
                  <Td>
                    <Badge tone={PROPOSAL_STATUS[p.status].tone}>{PROPOSAL_STATUS[p.status].label}</Badge>
                  </Td>
                  <Td className="whitespace-nowrap">{formatDateTime(p.createdAt)}</Td>
                </tr>
              ))}
            </Table>
            <div className="mt-4 flex gap-2">
              {cursor && (
                <Button variant="secondary" onClick={() => setCursor(undefined)}>
                  Newest
                </Button>
              )}
              {list.data?.nextCursor && (
                <Button variant="secondary" onClick={() => setCursor(list.data!.nextCursor!)}>
                  Older
                </Button>
              )}
            </div>
          </>
        )}
      </Card>
    </>
  );
}
