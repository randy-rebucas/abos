'use client';

import { SPECIES_GROUPS, type SpeciesGroup, type SpeciesRecord } from '@abos/contracts';
import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { FormShell } from '@/components/customer-form';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { SPECIES_STATUS_TONE } from '@/lib/platform';

interface Summary {
  id: string;
  scientificName: string;
  commonNames: string[];
  group: SpeciesGroup;
  status: SpeciesRecord['status'];
  publishedVersion: number | null;
  unpublishedChanges: boolean;
  updatedAt: string;
}

export default function PlatformSpeciesPage() {
  const router = useRouter();
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<SpeciesRecord['status'] | ''>('');
  const [group, setGroup] = useState<SpeciesGroup | ''>('');
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState({ scientificName: '', commonNames: '', group: '' as SpeciesGroup | '' });
  const [error, setError] = useState<string | null>(null);

  const list = useInfiniteQuery({
    queryKey: ['platform-species', search, status, group],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: Summary[]; nextCursor: string | null }>('/platform/species', {
        tenant: false,
        query: {
          q: search || undefined,
          status: status || undefined,
          group: group || undefined,
          cursor: pageParam,
          limit: 50,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  const create = useMutation({
    mutationFn: () => {
      if (!draft.group) throw new Error('Choose a species group.');
      return api<SpeciesRecord>('/platform/species', {
        method: 'POST',
        tenant: false,
        body: {
          scientificName: draft.scientificName.trim(),
          commonNames: draft.commonNames
            .split(',')
            .map((n) => n.trim())
            .filter(Boolean),
          group: draft.group,
        },
      });
    },
    onSuccess: (s) => router.push(`/platform/species/${s.id}`),
    onError: (e) => setError(failureMessage(e)),
  });

  return (
    <>
      <PageHeader
        title="Species knowledge"
        description="The global species catalog every business reads. Every fact needs a source before publishing; businesses see published versions only. Leave unknown facts empty: never guess."
        actions={!creating && <Button onClick={() => setCreating(true)}>New species</Button>}
      />
      <div className="space-y-6">
        {creating && (
          <Card
            title="New species"
            description="Starts as a draft. Add facts and their sources on the next page."
          >
            <FormShell
              onSubmit={() => {
                setError(null);
                create.mutate();
              }}
            >
              {error && <Alert>{error}</Alert>}
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Scientific name" hint="Binomial, such as Paracheirodon innesi.">
                  <Input
                    value={draft.scientificName}
                    onChange={(e) => setDraft({ ...draft, scientificName: e.target.value })}
                    maxLength={160}
                    required
                  />
                </Field>
                <Field label="Common names" hint="Separated by commas.">
                  <Input
                    value={draft.commonNames}
                    onChange={(e) => setDraft({ ...draft, commonNames: e.target.value })}
                  />
                </Field>
                <Field label="Group">
                  <Select
                    value={draft.group}
                    onChange={(e) => setDraft({ ...draft, group: e.target.value as SpeciesGroup })}
                    required
                  >
                    <option value="">Choose…</option>
                    {Object.entries(SPECIES_GROUPS).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <div className="flex gap-2">
                <Button type="submit" busy={create.isPending}>
                  Create draft
                </Button>
                <Button type="button" variant="secondary" onClick={() => setCreating(false)}>
                  Cancel
                </Button>
              </div>
            </FormShell>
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
                aria-label="Search species"
                placeholder="Scientific or common name"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                maxLength={80}
                className="w-64"
              />
              <Button type="submit" variant="secondary">
                Search
              </Button>
            </form>
            <Select
              aria-label="Status"
              value={status}
              onChange={(e) => setStatus(e.target.value as typeof status)}
              className="w-40"
            >
              <option value="">All statuses</option>
              <option value="draft">Draft</option>
              <option value="published">Published</option>
              <option value="archived">Archived</option>
            </Select>
            <Select
              aria-label="Group"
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
          </div>
          {list.isError ? (
            <Alert>{errorMessage(list.error)}</Alert>
          ) : list.isLoading ? (
            <Loading />
          ) : items.length === 0 ? (
            <EmptyState title={search || status || group ? 'No species match' : 'No species yet'}>
              Nothing is seeded: add species one at a time, with a source for every fact.
            </EmptyState>
          ) : (
            <>
              <Table head={['Scientific name', 'Common names', 'Group', 'Status', 'Version', 'Updated']}>
                {items.map((s) => (
                  <tr key={s.id} className="hover:bg-canvas">
                    <Td>
                      <Link
                        href={`/platform/species/${s.id}`}
                        className="italic text-brand-700 hover:underline"
                      >
                        {s.scientificName}
                      </Link>
                    </Td>
                    <Td>{s.commonNames.join(', ') || '—'}</Td>
                    <Td className="text-xs">{SPECIES_GROUPS[s.group]}</Td>
                    <Td>
                      <Badge tone={SPECIES_STATUS_TONE[s.status]}>{s.status}</Badge>
                      {s.unpublishedChanges && s.status !== 'draft' && (
                        <div className="text-xs text-warn">unpublished changes</div>
                      )}
                    </Td>
                    <Td>{s.publishedVersion ?? '—'}</Td>
                    <Td className="whitespace-nowrap text-xs">{formatDateTime(s.updatedAt)}</Td>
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
