'use client';

import type { LivestockTransfer } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Alert, BackLink, Card, Facts, Loading, PageHeader } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatMoney } from '@/lib/format';

export default function TransferPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const doc = useQuery({
    queryKey: ['livestock-transfer', tenantId, id],
    queryFn: () => api<LivestockTransfer>(`/livestock/transfers/${id}`),
  });

  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const t = doc.data;

  return (
    <>
      <BackLink href="/livestock/transfers">Tank moves</BackLink>
      <PageHeader
        title={`Tank move ${t.number}`}
        description={`${t.quantity} head${t.quantity === 1 ? '' : 's'} of ${t.listingName}`}
      />
      <Card>
        <Facts
          items={[
            ['From', t.fromTankCode ?? 'No tank'],
            ['To', t.toTankCode ?? 'No tank'],
            ['Heads', t.quantity],
            [
              'Batch',
              <Link
                key="b"
                href={`/livestock/batches/${t.batchId}`}
                className="font-mono text-brand-700 hover:underline"
              >
                {t.batchNumber}
              </Link>,
            ],
            ['Listing', t.listingName],
            [
              'Animal',
              t.itemId ? (
                <Link
                  key="a"
                  href={`/livestock/animals/${t.itemId}`}
                  className="font-mono text-brand-700 hover:underline"
                >
                  {t.itemTag}
                </Link>
              ) : (
                '—'
              ),
            ],
            ['Value moved', formatMoney(t.value, currency)],
            ['Moved by', t.createdByName ?? '—'],
            ['When', formatDateTime(t.createdAt)],
          ]}
        />
        {t.note && <p className="mt-4 whitespace-pre-line text-sm text-ink-muted">{t.note}</p>}
      </Card>
    </>
  );
}
