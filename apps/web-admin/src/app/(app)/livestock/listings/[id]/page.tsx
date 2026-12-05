'use client';

import { SPECIES_GROUPS, type BatchSummary, type SpeciesListing } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { BatchStatusBadge } from '@/components/batch-status';
import { ListingForm, listingBody, listingDraft } from '@/components/listing-form';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  BackLink,
  Button,
  Card,
  EmptyState,
  Facts,
  Loading,
  PageHeader,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { TAX_CLASSES, useLivestockAccess } from '@/lib/livestock';

export default function ListingPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const access = useLivestockAccess();
  const tenantId = auth.tenant?.tenant.id;
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const doc = useQuery({
    queryKey: ['livestock-listing', tenantId, id],
    queryFn: () => api<SpeciesListing>(`/livestock/listings/${id}`),
  });
  const batches = useQuery({
    queryKey: ['livestock-batches', tenantId, 'listing', id],
    queryFn: () =>
      api<{ items: BatchSummary[]; nextCursor: string | null }>('/livestock/batches', {
        query: { listingId: id, limit: 50 },
      }),
  });

  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api<SpeciesListing>(`/livestock/listings/${id}`, { method: 'PATCH', body }),
    onSuccess: (l, body) => {
      setEditing(false);
      setError(null);
      setNotice(
        body.status === 'archived'
          ? 'Listing archived.'
          : body.status === 'active'
            ? 'Listing restored.'
            : 'Listing saved.',
      );
      qc.setQueryData(['livestock-listing', tenantId, id], l);
      void qc.invalidateQueries({ queryKey: ['livestock-listings', tenantId] });
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const l = doc.data;
  const hasBatches = (batches.data?.items.length ?? 0) > 0;

  return (
    <>
      <BackLink href="/livestock/listings">Listings</BackLink>
      <PageHeader
        title={l.name}
        description={l.code}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge status={l.status} />
            {access.manage && !editing && (
              <>
                <Button variant="secondary" onClick={() => setEditing(true)}>
                  Edit
                </Button>
                {l.status === 'active' ? (
                  <Button
                    variant="danger"
                    busy={patch.isPending}
                    onClick={() => patch.mutate({ status: 'archived' })}
                  >
                    Archive
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    busy={patch.isPending}
                    onClick={() => patch.mutate({ status: 'active' })}
                  >
                    Restore
                  </Button>
                )}
              </>
            )}
          </div>
        }
      />
      <div className="space-y-6">
        {!editing && error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        {editing ? (
          <Card title="Edit listing">
            <ListingForm
              initial={listingDraft(l)}
              submitLabel="Save"
              busy={patch.isPending}
              error={error}
              trackingFixed={hasBatches}
              onSubmit={(d) => {
                setError(null);
                try {
                  const body: Record<string, unknown> = listingBody(d);
                  if (hasBatches) delete body.individualTracking;
                  patch.mutate(body);
                } catch (e) {
                  setError(failureMessage(e));
                }
              }}
              onCancel={() => {
                setError(null);
                setEditing(false);
              }}
            />
          </Card>
        ) : (
          <Card>
            <Facts
              items={[
                ['On hand', `${l.onHand} heads`],
                ['Saleable', `${l.saleable} heads`],
                ['Shelf price', formatMoney(l.price, l.currency)],
                ['Tax class', TAX_CLASSES[l.taxClass]],
                [
                  'Species',
                  l.speciesId ? (
                    <Link
                      key="s"
                      href={`/species/${l.speciesId}`}
                      className="italic text-brand-700 hover:underline"
                    >
                      {l.scientificName}
                    </Link>
                  ) : l.scientificName ? (
                    <span key="s">
                      <span className="italic">{l.scientificName}</span>{' '}
                      <span className="text-xs text-ink-muted">(named by the shop)</span>
                    </span>
                  ) : (
                    '—'
                  ),
                ],
                ['Group', SPECIES_GROUPS[l.group]],
                ['Size grade', l.sizeGrade ?? '—'],
                ['Tracking', l.individualTracking ? 'Each animal' : 'By head count'],
                ['Updated', formatDateTime(l.updatedAt)],
              ]}
            />
            {l.description && (
              <p className="mt-4 whitespace-pre-line text-sm text-ink-muted">{l.description}</p>
            )}
          </Card>
        )}
        <Card title="Batches" description="The 50 newest batches of this listing.">
          {batches.isError ? (
            <Alert>{errorMessage(batches.error)}</Alert>
          ) : batches.isLoading ? (
            <Loading />
          ) : !hasBatches ? (
            <EmptyState title="No batches yet" />
          ) : (
            <Table head={['Number', 'Acquired', 'Warehouse', 'Status', 'On hand / received', 'Value']}>
              {batches.data!.items.map((b) => (
                <tr key={b.id}>
                  <Td>
                    <Link
                      href={`/livestock/batches/${b.id}`}
                      className="font-mono text-xs font-medium text-brand-700 hover:underline"
                    >
                      {b.number}
                    </Link>
                  </Td>
                  <Td className="whitespace-nowrap">{formatDate(b.acquiredOn)}</Td>
                  <Td className="font-mono text-xs">{b.warehouseCode}</Td>
                  <Td>
                    <BatchStatusBadge status={b.status} quarantineUntil={b.quarantineUntil} />
                  </Td>
                  <Td>
                    {b.onHand} / {b.quantityReceived}
                  </Td>
                  <Td className="whitespace-nowrap">{formatMoney(b.value, b.currency)}</Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}
