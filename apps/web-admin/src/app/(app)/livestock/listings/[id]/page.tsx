'use client';

import {
  LISTING_IMAGES_MAX,
  PRODUCT_IMAGE_MAX_BYTES,
  PRODUCT_IMAGE_TYPES,
  SPECIES_GROUPS,
  type BatchSummary,
  type SpeciesListing,
} from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ImagePlus, X } from 'lucide-react';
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
import { api, errorMessage, failureMessage, upload } from '@/lib/api';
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
        <PicturesCard
          listing={l}
          canManage={access.manage}
          onSaved={(x, message) => {
            setError(null);
            setNotice(message);
            qc.setQueryData(['livestock-listing', tenantId, id], x);
            void qc.invalidateQueries({ queryKey: ['livestock-listings', tenantId] });
          }}
          onError={(e) => {
            setNotice(null);
            setError(failureMessage(e));
          }}
        />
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

function PicturesCard({
  listing: l,
  canManage,
  onSaved,
  onError,
}: {
  listing: SpeciesListing;
  canManage: boolean;
  onSaved: (l: SpeciesListing, message: string) => void;
  onError: (e: unknown) => void;
}) {
  const add = useMutation({
    mutationFn: (file: File) => {
      if (!(PRODUCT_IMAGE_TYPES as readonly string[]).includes(file.type))
        throw new Error('Choose a JPEG, PNG or WebP image.');
      if (file.size > PRODUCT_IMAGE_MAX_BYTES) throw new Error('Images can be at most 5 MB.');
      return upload<SpeciesListing>(`/livestock/listings/${l.id}/images`, file);
    },
    onSuccess: (x) => onSaved(x, 'Picture added.'),
    onError,
  });
  const remove = useMutation({
    mutationFn: (imageId: string) =>
      api<SpeciesListing>(`/livestock/listings/images/${imageId}`, { method: 'DELETE' }),
    onSuccess: (x) => onSaved(x, 'Picture removed.'),
    onError,
  });
  return (
    <Card title="Pictures" description="Shown in the listings and in the online store. The first one is the thumbnail.">
      <div className="flex flex-wrap gap-3">
        {l.images.map((img) => (
          <figure key={img.id} className="relative">
            {/* Signed, short-lived links to private object storage. */}
            <img src={img.url} alt={l.name} className="size-28 rounded-md border border-line object-cover" />
            {canManage && (
              <button
                type="button"
                aria-label="Remove picture"
                disabled={remove.isPending}
                onClick={() => remove.mutate(img.id)}
                className="absolute right-1 top-1 rounded-full bg-surface/90 p-1 text-ink-muted shadow hover:text-danger"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            )}
          </figure>
        ))}
        {canManage && l.images.length < LISTING_IMAGES_MAX && (
          <label className="flex size-28 cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed border-line text-xs text-ink-muted hover:bg-canvas">
            <ImagePlus className="size-5" aria-hidden />
            {add.isPending ? 'Uploading…' : 'Add picture'}
            <input
              type="file"
              accept={PRODUCT_IMAGE_TYPES.join(',')}
              className="sr-only"
              disabled={add.isPending}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) add.mutate(f);
              }}
            />
          </label>
        )}
        {!canManage && l.images.length === 0 && <p className="text-sm text-ink-muted">No pictures.</p>}
      </div>
    </Card>
  );
}
