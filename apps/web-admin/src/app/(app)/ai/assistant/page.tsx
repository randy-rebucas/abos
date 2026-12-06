'use client';

import {
  ASSISTANT_MESSAGE_MAX_CHARS,
  ASSISTANTS,
  type AiPhoto,
  type AssistantKind,
  type BatchSummary,
  CONVERSATION_RETENTION_DAYS,
  type Conversation,
  type ConversationSummary,
  type SpeciesSummary,
} from '@abos/contracts';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { AssistantPhotos } from '@/components/assistant-answer';
import { BatchPicker } from '@/components/batch-picker';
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
  Textarea,
} from '@/components/ui';
import { aiErrorMessage } from '@/lib/ai';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime } from '@/lib/format';
import { useLivestockAccess, useTanks } from '@/lib/livestock';

type Page = { items: ConversationSummary[]; nextCursor: string | null };

/**
 * The assistants (spec §4.2, §4.4, §4.5, §4.6): care and health questions, optionally about a tank,
 * batch or species; the aquarium consultant, which plans from the business's catalog; and the
 * business assistant, which reads fixed reports. Every statement cites its sources; prices, totals
 * and report figures come from ABOS, not the model; ABOS never gives medication advice.
 */
export default function AssistantPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Assistant />
    </Suspense>
  );
}

function Assistant() {
  const tenantId = useAuth().tenant?.tenant.id;
  const list = useInfiniteQuery({
    queryKey: ['assistant-threads', tenantId],
    queryFn: ({ pageParam }) => api<Page>('/assistant/conversations', { query: { cursor: pageParam } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <>
      <PageHeader
        title="AI assistant"
        description="Care and health questions, aquarium plans from your catalog, and questions about the business, answered from published knowledge, your records and fixed reports, with the sources of every statement. It never recommends medication or doses."
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <NewQuestion />
        <Card
          title="Your conversations"
          description={`Only you can see them. Each is deleted ${CONVERSATION_RETENTION_DAYS} days after its last message.`}
        >
          {list.isLoading ? (
            <Loading />
          ) : list.isError ? (
            <Alert>{errorMessage(list.error)}</Alert>
          ) : items.length === 0 ? (
            <EmptyState title="No conversations yet">Ask a question to start one.</EmptyState>
          ) : (
            <ul className="divide-y divide-line">
              {items.map((c) => (
                <li key={c.id} className="py-2.5">
                  <Link href={`/ai/assistant/${c.id}`} className="font-medium text-brand-700 hover:underline">
                    {c.title}
                  </Link>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                    <Badge
                      tone={
                        c.assistant === 'health' ? 'warn' : c.assistant === 'business' ? 'neutral' : 'brand'
                      }
                    >
                      {ASSISTANTS[c.assistant].name}
                    </Badge>
                    {c.context.branch && <span>Branch {c.context.branch.code}</span>}
                    {c.context.batch && <span>Batch {c.context.batch.number}</span>}
                    {c.context.tank && <span>Tank {c.context.tank.code}</span>}
                    {c.context.species && <span className="italic">{c.context.species.scientificName}</span>}
                    <span>{formatDateTime(c.lastMessageAt)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {list.hasNextPage && (
            <div className="mt-3">
              <Button
                variant="secondary"
                busy={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
              >
                Load more
              </Button>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}

function NewQuestion() {
  const params = useSearchParams();
  const router = useRouter();
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const branches = auth.tenant?.branches ?? [];
  const access = useLivestockAccess();
  const tanks = useTanks(undefined, access.tanks);
  const asked = params.get('assistant');
  const [assistant, setAssistant] = useState<AssistantKind>(
    asked === 'health' || asked === 'consultant' || asked === 'business' ? asked : 'care',
  );
  const aquatic = assistant === 'care' || assistant === 'health';
  const [branchId, setBranchId] = useState(auth.branchId ?? branches[0]?.id ?? '');
  const [tankId, setTankId] = useState(params.get('tank') ?? '');
  const [batch, setBatch] = useState<{ id: string; label: string } | null>(
    params.get('batch') ? { id: params.get('batch')!, label: 'the chosen batch' } : null,
  );
  const [species, setSpecies] = useState<{ id: string; label: string } | null>(null);
  const [q, setQ] = useState('');
  const [message, setMessage] = useState('');
  const [photos, setPhotos] = useState<AiPhoto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const found = useQuery({
    queryKey: ['species-search', tenantId, q],
    queryFn: () => api<{ items: SpeciesSummary[] }>('/species', { query: { q, limit: 8 } }),
    enabled: assistant === 'care' && q.trim().length >= 2,
  });
  const ask = useMutation({
    mutationFn: () =>
      api<Conversation>('/assistant/conversations', {
        method: 'POST',
        body: {
          assistant,
          tankId: aquatic ? tankId || null : null,
          batchId: aquatic ? (batch?.id ?? null) : null,
          branchId: assistant === 'consultant' ? branchId || null : null,
          speciesId: assistant === 'care' ? (species?.id ?? null) : null,
          message: message.trim(),
          photoIds: assistant === 'health' ? photos.map((p) => p.id) : [],
        },
      }),
    onSuccess: (c) => router.push(`/ai/assistant/${c.id}`),
    onError: (e) => setError(aiErrorMessage(e)),
  });

  return (
    <Card title="Ask a question">
      <div className="space-y-4">
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Assistant">
          {(['care', 'health', 'consultant', 'business'] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={assistant === k}
              onClick={() => setAssistant(k)}
              className={`rounded-md border p-3 text-left text-sm ${
                assistant === k ? 'border-brand-600 bg-brand-50' : 'border-line hover:bg-canvas'
              }`}
            >
              <span className="font-medium">{ASSISTANTS[k].name}</span>
              <span className="mt-0.5 block text-xs text-ink-muted">{ASSISTANTS[k].description}</span>
            </button>
          ))}
        </div>

        {assistant === 'consultant' && branches.length > 0 && (
          <Field
            label="Branch for prices and stock"
            hint="The plan uses this branch's prices and stock; items not in stock are marked, not hidden."
          >
            <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code} · {b.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {assistant === 'business' && (
          <p className="text-xs text-ink-muted">
            Answers come from fixed reports you are allowed to read (sales by species, mortality, restock,
            supplier prices, receivables, cash after bills due). Every figure is shown with the report it came
            from.
          </p>
        )}

        <div className={`grid gap-4 md:grid-cols-2 ${aquatic ? '' : 'hidden'}`}>
          {access.tanks && (
            <Field label="Tank (optional)" hint="Its water readings and safe ranges are used.">
              <Select value={tankId} onChange={(e) => setTankId(e.target.value)}>
                <option value="">No tank</option>
                {tanks.data?.items.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.code} · {t.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {assistant === 'care' && (
            <Field label="Species (optional)" hint="Its published care facts come first.">
              {species ? (
                <div className="flex items-center gap-2 text-sm">
                  <span className="italic">{species.label}</span>
                  <Button variant="secondary" onClick={() => setSpecies(null)}>
                    Change
                  </Button>
                </div>
              ) : (
                <div>
                  <Input
                    type="search"
                    placeholder="Search published species"
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    maxLength={80}
                  />
                  {(found.data?.items.length ?? 0) > 0 && q.trim().length >= 2 && (
                    <ul className="mt-1 rounded-md border border-line text-sm">
                      {found.data!.items.map((s) => (
                        <li key={s.id}>
                          <button
                            type="button"
                            className="w-full px-2 py-1 text-left hover:bg-canvas"
                            onClick={() => {
                              setSpecies({ id: s.id, label: s.scientificName });
                              setQ('');
                            }}
                          >
                            {s.commonNames[0] ? `${s.commonNames[0]} · ` : ''}
                            <span className="italic">{s.scientificName}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </Field>
          )}
        </div>
        {access.read && aquatic && (
          <div className="space-y-1.5">
            <span className="text-sm font-medium">Batch (optional)</span>
            <p className="text-xs text-ink-muted">
              {assistant === 'health'
                ? 'Its recent observations, deaths and status are used, and a health observation can be proposed for it.'
                : 'Its listing and status are used.'}
              {batch && batch.label === 'the chosen batch' ? ' A batch was chosen from another page.' : ''}
            </p>
            <BatchPicker
              value={batch?.id ?? ''}
              onPick={(b: BatchSummary | null) => setBatch(b ? { id: b.id, label: b.number } : null)}
            />
          </div>
        )}

        <Field
          label={
            assistant === 'health'
              ? 'What do you see?'
              : assistant === 'consultant'
                ? 'What would you like to set up?'
                : 'Your question'
          }
          hint={
            assistant === 'health'
              ? 'Signs, how many animals, since when, and any changes to the tank.'
              : assistant === 'consultant'
                ? 'For example: a 120-litre community planted tank for a beginner, budget 8,000.'
                : assistant === 'business'
                  ? 'For example: which species made the most profit last month? Which suppliers sell this filter cheapest? How much money is left after bills due this month?'
                  : 'For example: what temperature and tank size does this species need?'
          }
        >
          <Textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            maxLength={ASSISTANT_MESSAGE_MAX_CHARS}
            rows={4}
          />
        </Field>

        {assistant === 'health' && (
          <div className="space-y-1.5">
            <span className="text-sm font-medium">Photos (optional)</span>
            <p className="text-xs text-ink-muted">
              Clear photos of the affected animals. Location and camera details are removed. Photos alone
              cannot confirm a cause.
            </p>
            <AssistantPhotos photos={photos} onChange={setPhotos} onError={setError} />
          </div>
        )}

        {error && <Alert>{error}</Alert>}
        <div>
          <Button busy={ask.isPending} disabled={message.trim().length === 0} onClick={() => ask.mutate()}>
            Ask
          </Button>
          <p className="mt-2 text-xs text-ink-muted">
            Uses AI credits from this month’s allowance. Answers are suggestions to check, never a diagnosis
            {` (thread kept until ${formatDate(new Date(Date.now() + CONVERSATION_RETENTION_DAYS * 86_400_000).toISOString())} unless you add to it)`}
            .
          </p>
        </div>
      </div>
    </Card>
  );
}
