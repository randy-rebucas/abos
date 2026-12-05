'use client';

import { KNOWLEDGE_DOCUMENT_KINDS, type KnowledgeDocument } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { knowledgeBody, KnowledgeForm, toKnowledgeDraft } from '@/components/knowledge-form';
import { Alert, BackLink, Badge, Button, Card, Facts, Loading, PageHeader } from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';

export default function KnowledgeDocumentPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const qc = useQueryClient();
  const doc = useQuery({
    queryKey: ['knowledge-document', tenantId, id],
    queryFn: () => api<KnowledgeDocument>(`/knowledge/documents/${id}`),
  });
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const update = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api<KnowledgeDocument>(`/knowledge/documents/${id}`, { method: 'PATCH', body }),
    onSuccess: (d) => {
      setError(null);
      setEditing(false);
      qc.setQueryData(['knowledge-document', tenantId, id], d);
      void qc.invalidateQueries({ queryKey: ['knowledge-documents'] });
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const d = doc.data;
  const canManage = auth.can('knowledge.documents.manage');

  return (
    <>
      <BackLink href="/knowledge">Knowledge</BackLink>
      <PageHeader
        title={d.title}
        description={KNOWLEDGE_DOCUMENT_KINDS[d.kind]}
        actions={
          canManage &&
          !editing && (
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => setEditing(true)}>
                Edit
              </Button>
              <Button
                variant={d.status === 'active' ? 'danger' : 'secondary'}
                busy={update.isPending}
                onClick={() => update.mutate({ status: d.status === 'active' ? 'archived' : 'active' })}
              >
                {d.status === 'active' ? 'Archive' : 'Restore'}
              </Button>
            </div>
          )
        }
      />
      <div className="space-y-6">
        {error && !editing && <Alert>{error}</Alert>}
        {editing ? (
          <KnowledgeForm
            initial={toKnowledgeDraft(d)}
            busy={update.isPending}
            error={error}
            submitLabel="Save changes"
            onSubmit={(draft) => {
              setError(null);
              update.mutate(knowledgeBody(draft));
            }}
            onCancel={() => {
              setError(null);
              setEditing(false);
            }}
          />
        ) : (
          <>
            <Card>
              <Facts
                items={[
                  [
                    'Status',
                    <Badge key="s" tone={d.status === 'active' ? 'success' : 'neutral'}>
                      {d.status === 'active' ? 'Active' : 'Archived (not searched)'}
                    </Badge>,
                  ],
                  ['Version', String(d.version)],
                  [
                    'Search',
                    d.embeddedCount >= d.chunkCount
                      ? `By words and meaning (${d.chunkCount} parts)`
                      : `By words; ${d.embeddedCount} of ${d.chunkCount} parts by meaning`,
                  ],
                  [
                    'Updated',
                    `${formatDateTime(d.updatedAt)}${d.updatedByName ? ` by ${d.updatedByName}` : ''}`,
                  ],
                  ['Source', d.sourceNote ?? '—'],
                ]}
              />
            </Card>
            <Card title="Text">
              <div className="whitespace-pre-line text-sm leading-6">{d.body}</div>
            </Card>
          </>
        )}
      </div>
    </>
  );
}
