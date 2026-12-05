'use client';

import type { LivestockWriteDown } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Alert, BackLink, Card, Facts, Loading, PageHeader } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatMoney } from '@/lib/format';

export default function WriteDownPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const doc = useQuery({
    queryKey: ['livestock-write-down', tenantId, id],
    queryFn: () => api<LivestockWriteDown>(`/livestock/write-downs/${id}`),
  });

  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const w = doc.data;

  return (
    <>
      <BackLink href="/livestock/write-downs">Write-downs</BackLink>
      <PageHeader title={`Write-down ${w.number}`} description={w.listingName} />
      <div className="space-y-6">
        <Card>
          <Facts
            items={[
              ['Amount', formatMoney(w.amount, w.currency)],
              ['Value before', formatMoney(w.valueBefore, w.currency)],
              ['Value after', formatMoney(w.valueAfter, w.currency)],
              [
                'Batch',
                <Link
                  key="b"
                  href={`/livestock/batches/${w.batchId}`}
                  className="font-mono text-brand-700 hover:underline"
                >
                  {w.batchNumber}
                </Link>,
              ],
              ['Written down by', w.createdByName ?? '—'],
              ['When', formatDateTime(w.createdAt)],
            ]}
          />
          <div className="mt-4">
            <p className="text-xs uppercase tracking-wide text-ink-muted">Reason</p>
            <p className="mt-0.5 whitespace-pre-line text-sm">{w.reason}</p>
          </div>
        </Card>
      </div>
    </>
  );
}
