'use client';

import { SPECIES_GROUPS, type SpeciesGroup, type SpeciesListing } from '@abos/contracts';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ImageOff, Plus, Upload } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { ListingForm, listingBody, listingDraft } from '@/components/listing-form';
import { StatusBadge } from '@/components/status-badge';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { buttonVariants } from '@/components/ui/button';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatMoney } from '@/lib/format';
import { useLivestockAccess } from '@/lib/livestock';

export default function ListingsPage() {
  const auth = useAuth();
  const access = useLivestockAccess();
  const tenantId = auth.tenant?.tenant.id;
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState<SpeciesGroup | ''>('');
  const [status, setStatus] = useState<'active' | 'archived' | ''>('active');
  const [creating, setCreating] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const list = useInfiniteQuery({
    queryKey: ['livestock-listings', tenantId, search, group, status, 'page'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: SpeciesListing[]; nextCursor: string | null }>('/livestock/listings', {
        query: {
          q: search || undefined,
          group: group || undefined,
          status: status || undefined,
          cursor: pageParam,
          limit: 50,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: access.read,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  const create = useMutation({
    mutationFn: (body: ReturnType<typeof listingBody>) =>
      api<SpeciesListing>('/livestock/listings', { method: 'POST', body }),
    onSuccess: (l) => {
      setCreating(false);
      setFormKey(formKey + 1);
      setNotice(`Listing ${l.code} added.`);
      void qc.invalidateQueries({ queryKey: ['livestock-listings', tenantId] });
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (!access.read) return <Alert>Your role does not include livestock listings.</Alert>;

  return (
    <>
      <PageHeader
        title="Species listings"
        description="What the shop sells, such as a species in one size grade. Batches of animals are recorded against a listing."
        actions={
          access.manage &&
          !creating && (
            <div className="flex gap-2">
              <Link
                href="/settings/import?kind=species_listings"
                className={buttonVariants({ variant: 'outline' })}
              >
                <Upload className="size-4" aria-hidden /> Import
              </Link>
              <Button
                onClick={() => {
                  setNotice(null);
                  setError(null);
                  setCreating(true);
                }}
              >
                <Plus className="size-4" aria-hidden /> New listing
              </Button>
            </div>
          )
        }
      />
      <div className="space-y-6">
        {notice && <Alert kind="success">{notice}</Alert>}
        {creating && (
          <Card
            title="New listing"
            description="Species knowledge is curated by ABOS and grows over time. If a species is not there yet, name it yourself."
          >
            <ListingForm
              key={formKey}
              initial={listingDraft(null)}
              submitLabel="Add listing"
              busy={create.isPending}
              error={error}
              onSubmit={(d) => {
                setError(null);
                try {
                  create.mutate(listingBody(d));
                } catch (e) {
                  setError(failureMessage(e));
                }
              }}
              onCancel={() => setCreating(false)}
            />
          </Card>
        )}
        <Card>
          <div className="mb-4 flex flex-wrap gap-2">
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                setSearch(q.trim());
              }}
            >
              <Input
                type="search"
                aria-label="Search listings"
                placeholder="Code or name"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                maxLength={80}
                className="w-56"
              />
              <Button type="submit" variant="secondary">
                Search
              </Button>
            </form>
            <Select
              aria-label="Species group"
              value={group}
              onChange={(e) => setGroup(e.target.value as SpeciesGroup | '')}
              className="w-52"
            >
              <option value="">All groups</option>
              {Object.entries(SPECIES_GROUPS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Status"
              value={status}
              onChange={(e) => setStatus(e.target.value as typeof status)}
              className="w-40"
            >
              <option value="active">Active</option>
              <option value="archived">Archived</option>
              <option value="">All</option>
            </Select>
          </div>
          {list.isError ? (
            <Alert>{errorMessage(list.error)}</Alert>
          ) : list.isLoading ? (
            <Loading />
          ) : items.length === 0 ? (
            <EmptyState title="No listings match">
              {access.manage ? 'Add a listing for each species and size you sell.' : undefined}
            </EmptyState>
          ) : (
            <>
              <Table head={['', 'Code', 'Name', 'Species', 'Group', 'Price', 'On hand', 'Saleable', 'Status']}>
                {items.map((l) => (
                  <tr key={l.id} className="hover:bg-canvas">
                    <Td className="w-14">
                      {l.images[0] ? (
                        // Signed, short-lived links to private object storage.
                        <img
                          src={l.images[0].url}
                          alt=""
                          className="size-10 rounded border border-line object-cover"
                        />
                      ) : (
                        <div className="flex size-10 items-center justify-center rounded border border-dashed border-line text-ink-faint">
                          <ImageOff className="size-4" aria-hidden />
                        </div>
                      )}
                    </Td>
                    <Td>
                      <Link
                        href={`/livestock/listings/${l.id}`}
                        className="font-mono text-xs font-medium text-brand-700 hover:underline"
                      >
                        {l.code}
                      </Link>
                    </Td>
                    <Td>
                      <div className="font-medium">{l.name}</div>
                      {l.sizeGrade && <div className="text-xs text-ink-muted">{l.sizeGrade}</div>}
                      {l.individualTracking && <Badge tone="brand">tracked individually</Badge>}
                    </Td>
                    <Td>
                      {l.scientificName ? <span className="italic">{l.scientificName}</span> : '—'}
                      {!l.speciesId && l.scientificName && (
                        <div className="text-xs text-ink-muted">named by the shop</div>
                      )}
                    </Td>
                    <Td className="text-xs">{SPECIES_GROUPS[l.group]}</Td>
                    <Td className="whitespace-nowrap">{formatMoney(l.price, l.currency)}</Td>
                    <Td>{l.onHand}</Td>
                    <Td>{l.saleable}</Td>
                    <Td>
                      <StatusBadge status={l.status} />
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
