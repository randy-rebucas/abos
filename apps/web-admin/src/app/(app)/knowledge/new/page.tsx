'use client';

import type { KnowledgeDocument } from '@abos/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { knowledgeBody, KnowledgeForm, toKnowledgeDraft } from '@/components/knowledge-form';
import { BackLink, PageHeader } from '@/components/ui';
import { api, failureMessage } from '@/lib/api';

export default function NewKnowledgeDocumentPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (body: ReturnType<typeof knowledgeBody>) =>
      api<KnowledgeDocument>('/knowledge/documents', { method: 'POST', body }),
    onSuccess: (d) => {
      void qc.invalidateQueries({ queryKey: ['knowledge-documents'] });
      router.push(`/knowledge/${d.id}`);
    },
    onError: (e) => setError(failureMessage(e)),
  });
  return (
    <>
      <BackLink href="/knowledge">Knowledge</BackLink>
      <PageHeader
        title="New document"
        description="Visible to everyone in this business who can read knowledge."
      />
      <KnowledgeForm
        initial={toKnowledgeDraft(null)}
        busy={create.isPending}
        error={error}
        submitLabel="Save document"
        onSubmit={(d) => {
          setError(null);
          create.mutate(knowledgeBody(d));
        }}
        onCancel={() => router.push('/knowledge')}
      />
    </>
  );
}
