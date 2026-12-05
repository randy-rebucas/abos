'use client';

import {
  KNOWLEDGE_DOCUMENT_KINDS,
  type KnowledgeDocumentSummary,
  type KnowledgeSearchResult,
} from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';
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
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';

const MATCHED: Record<string, string> = { words: 'Words', meaning: 'Meaning', both: 'Words and meaning' };

/**
 * Knowledge (Milestone 8a): the business's own documents (procedures, policies, care sheets) and
 * ABOS's published species knowledge, searched together. Every result names its document and, for
 * ABOS knowledge, the sources behind it.
 */
export default function KnowledgePage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const [q, setQ] = useState('');
  const [scope, setScope] = useState<'all' | 'business' | 'global'>('all');
  const [submitted, setSubmitted] = useState<{ q: string; scope: string } | null>(null);
  const search = useQuery({
    queryKey: ['knowledge-search', tenantId, submitted],
    queryFn: () => api<KnowledgeSearchResult>('/knowledge/search', { query: submitted! }),
    enabled: submitted !== null,
  });
  const docs = useQuery({
    queryKey: ['knowledge-documents', tenantId],
    queryFn: () =>
      api<{ items: KnowledgeDocumentSummary[]; nextCursor: string | null }>('/knowledge/documents'),
  });

  const onSearch = (e: FormEvent) => {
    e.preventDefault();
    if (q.trim().length >= 2) setSubmitted({ q: q.trim(), scope });
  };

  return (
    <>
      <PageHeader
        title="Knowledge"
        description="Your business's documents and ABOS species knowledge, searched by words and, when AI is on, by meaning."
        actions={
          auth.can('knowledge.documents.manage') && (
            <Link href="/knowledge/new">
              <Button>New document</Button>
            </Link>
          )
        }
      />
      <div className="space-y-6">
        <Card>
          <form onSubmit={onSearch} className="flex flex-wrap gap-2" role="search">
            <Input
              aria-label="Search knowledge"
              placeholder="Search, e.g. quarantine for new marine fish"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              className="min-w-64 flex-1"
              maxLength={300}
            />
            <Select
              aria-label="Where"
              value={scope}
              onChange={(e) => setScope(e.target.value as typeof scope)}
              className="w-48"
            >
              <option value="all">Everything</option>
              <option value="business">Our documents</option>
              <option value="global">ABOS species knowledge</option>
            </Select>
            <Button type="submit" disabled={q.trim().length < 2}>
              <Search className="size-4" aria-hidden /> Search
            </Button>
          </form>
          {submitted && (
            <div className="mt-5 space-y-3">
              {search.isLoading ? (
                <Loading label="Searching" />
              ) : search.isError || !search.data ? (
                <Alert>{errorMessage(search.error)}</Alert>
              ) : (
                <>
                  {search.data.semanticNote && <Alert kind="info">{search.data.semanticNote}</Alert>}
                  {search.data.hits.length === 0 ? (
                    <EmptyState title="Nothing found">
                      Only published knowledge and your own documents are searched. Nothing is made up.
                    </EmptyState>
                  ) : (
                    <ol className="space-y-3">
                      {search.data.hits.map((h) => (
                        <li key={h.chunkId} className="rounded-md border border-line p-4">
                          <div className="flex flex-wrap items-center gap-2">
                            {h.scope === 'business' ? (
                              <Link
                                href={`/knowledge/${h.documentId}`}
                                className="font-medium text-brand-700 hover:underline"
                              >
                                {h.documentTitle}
                              </Link>
                            ) : h.sourceId ? (
                              <Link
                                href={`/species/${h.sourceId}`}
                                className="font-medium text-brand-700 hover:underline"
                              >
                                {h.documentTitle}
                              </Link>
                            ) : (
                              <span className="font-medium">{h.documentTitle}</span>
                            )}
                            <Badge tone={h.scope === 'global' ? 'brand' : 'neutral'}>
                              {h.scope === 'global' ? 'ABOS knowledge' : 'Our document'}
                            </Badge>
                            <span className="text-xs text-ink-muted">
                              Version {h.version} · matched by {MATCHED[h.matchedBy]?.toLowerCase()}
                            </span>
                          </div>
                          <p className="mt-2 whitespace-pre-line text-sm">{h.text}</p>
                          {h.sources.length > 0 && (
                            <p className="mt-2 text-xs text-ink-muted">
                              Sources:{' '}
                              {h.sources.map((s, i) => (
                                <span key={i}>
                                  {i > 0 && '; '}
                                  {s.url ? (
                                    <a
                                      href={s.url}
                                      target="_blank"
                                      rel="noreferrer noopener"
                                      className="underline"
                                    >
                                      {s.title}
                                    </a>
                                  ) : (
                                    s.title
                                  )}
                                </span>
                              ))}
                            </p>
                          )}
                        </li>
                      ))}
                    </ol>
                  )}
                </>
              )}
            </div>
          )}
        </Card>

        <Card title="Our documents">
          {docs.isLoading ? (
            <Loading />
          ) : docs.isError ? (
            <Alert>{errorMessage(docs.error)}</Alert>
          ) : (docs.data?.items.length ?? 0) === 0 ? (
            <EmptyState title="No documents yet">
              Add procedures, policies and care sheets your team should be able to find.
            </EmptyState>
          ) : (
            <Table head={['Title', 'Kind', 'Status', 'Version', 'Indexed', 'Updated']}>
              {docs.data!.items.map((d) => (
                <tr key={d.id}>
                  <Td>
                    <Link href={`/knowledge/${d.id}`} className="font-medium text-brand-700 hover:underline">
                      {d.title}
                    </Link>
                  </Td>
                  <Td>{KNOWLEDGE_DOCUMENT_KINDS[d.kind]}</Td>
                  <Td>
                    <Badge tone={d.status === 'active' ? 'success' : 'neutral'}>
                      {d.status === 'active' ? 'Active' : 'Archived'}
                    </Badge>
                  </Td>
                  <Td>{d.version}</Td>
                  <Td className="text-xs">
                    {d.embeddedCount >= d.chunkCount
                      ? 'Words and meaning'
                      : d.embeddedCount === 0
                        ? 'Words'
                        : `${d.embeddedCount} of ${d.chunkCount} parts by meaning`}
                  </Td>
                  <Td className="whitespace-nowrap">
                    {formatDateTime(d.updatedAt)}
                    {d.updatedByName && <div className="text-xs text-ink-muted">{d.updatedByName}</div>}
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
