'use client';

import type { KnowledgeSource } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { FormShell } from '@/components/customer-form';
import {
  Alert,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Table,
  Td,
  Textarea,
} from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';

interface Draft {
  title: string;
  publisher: string;
  url: string;
  licence: string;
  notes: string;
}

const toDraft = (s: KnowledgeSource | null): Draft => ({
  title: s?.title ?? '',
  publisher: s?.publisher ?? '',
  url: s?.url ?? '',
  licence: s?.licence ?? '',
  notes: s?.notes ?? '',
});

const toBody = (d: Draft) => ({
  title: d.title.trim(),
  publisher: d.publisher.trim() || null,
  url: d.url.trim() || null,
  licence: d.licence.trim() || null,
  notes: d.notes.trim() || null,
});

export default function KnowledgeSourcesPage() {
  const qc = useQueryClient();
  const sources = useQuery({
    queryKey: ['platform-sources'],
    queryFn: () => api<{ items: KnowledgeSource[] }>('/platform/knowledge-sources', { tenant: false }),
  });
  const [editing, setEditing] = useState<KnowledgeSource | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: ({ source, draft }: { source: KnowledgeSource | null; draft: Draft }) =>
      source
        ? api<KnowledgeSource>(`/platform/knowledge-sources/${source.id}`, {
            method: 'PATCH',
            tenant: false,
            body: toBody(draft),
          })
        : api<KnowledgeSource>('/platform/knowledge-sources', {
            method: 'POST',
            tenant: false,
            body: toBody(draft),
          }),
    onSuccess: (s, v) => {
      setEditing(null);
      setError(null);
      setNotice(v.source ? `Saved “${s.title}”.` : `Added “${s.title}”.`);
      void qc.invalidateQueries({ queryKey: ['platform-sources'] });
    },
    onError: (e) => setError(failureMessage(e)),
  });

  const items = sources.data?.items ?? [];

  return (
    <>
      <PageHeader
        title="Knowledge sources"
        description="Books, papers, agencies and databases that species facts cite. Record the licence or permission under which ABOS uses each."
        actions={
          editing === null && (
            <Button
              onClick={() => {
                setNotice(null);
                setError(null);
                setEditing('new');
              }}
            >
              New source
            </Button>
          )
        }
      />
      <div className="space-y-6">
        {notice && <Alert kind="success">{notice}</Alert>}
        {editing !== null && (
          <SourceForm
            key={editing === 'new' ? 'new' : editing.id}
            source={editing === 'new' ? null : editing}
            busy={save.isPending}
            error={error}
            onSubmit={(draft) => {
              setError(null);
              save.mutate({ source: editing === 'new' ? null : editing, draft });
            }}
            onCancel={() => {
              setError(null);
              setEditing(null);
            }}
          />
        )}
        <Card>
          {sources.isError ? (
            <Alert>{errorMessage(sources.error)}</Alert>
          ) : sources.isLoading ? (
            <Loading />
          ) : items.length === 0 ? (
            <EmptyState title="No sources yet">Add a source before citing species facts.</EmptyState>
          ) : (
            <Table head={['Title', 'Publisher', 'Licence', 'Citations', '']}>
              {items.map((s) => (
                <tr key={s.id}>
                  <Td>
                    {s.url ? (
                      <a
                        href={s.url}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="font-medium text-brand-700 hover:underline"
                      >
                        {s.title}
                      </a>
                    ) : (
                      <span className="font-medium">{s.title}</span>
                    )}
                    {s.notes && <div className="text-xs text-ink-muted">{s.notes}</div>}
                  </Td>
                  <Td>{s.publisher ?? '—'}</Td>
                  <Td className="text-xs">{s.licence ?? '—'}</Td>
                  <Td>{s.citationCount}</Td>
                  <Td>
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setNotice(null);
                        setError(null);
                        setEditing(s);
                      }}
                    >
                      Edit
                    </Button>
                  </Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}

function SourceForm({
  source,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  source: KnowledgeSource | null;
  busy: boolean;
  error: string | null;
  onSubmit: (d: Draft) => void;
  onCancel: () => void;
}) {
  const [d, setD] = useState(() => toDraft(source));
  const set = (patch: Partial<Draft>) => setD({ ...d, ...patch });
  return (
    <Card title={source ? 'Edit source' : 'New source'}>
      <FormShell onSubmit={() => onSubmit(d)}>
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Title">
            <Input
              value={d.title}
              onChange={(e) => set({ title: e.target.value })}
              maxLength={200}
              required
            />
          </Field>
          <Field label="Publisher">
            <Input value={d.publisher} onChange={(e) => set({ publisher: e.target.value })} maxLength={120} />
          </Field>
          <Field label="Web address" hint="http or https.">
            <Input type="url" value={d.url} onChange={(e) => set({ url: e.target.value })} maxLength={500} />
          </Field>
          <Field label="Licence or permission">
            <Input value={d.licence} onChange={(e) => set({ licence: e.target.value })} maxLength={200} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Notes">
              <Textarea
                value={d.notes}
                onChange={(e) => set({ notes: e.target.value })}
                maxLength={1000}
                rows={2}
              />
            </Field>
          </div>
        </div>
        <div className="flex gap-2">
          <Button type="submit" busy={busy}>
            {source ? 'Save' : 'Add source'}
          </Button>
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </FormShell>
    </Card>
  );
}
