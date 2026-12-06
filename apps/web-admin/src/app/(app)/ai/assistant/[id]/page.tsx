'use client';

import {
  ASSISTANT_MESSAGE_MAX_CHARS,
  ASSISTANTS,
  type AiPhoto,
  type AssistantMessage,
  type Conversation,
} from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { AssistantAnswer, AssistantPhotos } from '@/components/assistant-answer';
import { Alert, BackLink, Badge, Button, Card, Field, Loading, PageHeader, Textarea } from '@/components/ui';
import { aiErrorMessage, PROPOSAL_STATUS } from '@/lib/ai';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime } from '@/lib/format';

/** One assistant thread: questions, answers with their sources, and a follow-up box. */
export default function ThreadPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const tenantId = useAuth().tenant?.tenant.id;
  const qc = useQueryClient();
  const key = ['assistant-thread', tenantId, id];
  const doc = useQuery({ queryKey: key, queryFn: () => api<Conversation>(`/assistant/conversations/${id}`) });
  const [message, setMessage] = useState('');
  const [photos, setPhotos] = useState<AiPhoto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: () =>
      api<Conversation>(`/assistant/conversations/${id}/messages`, {
        method: 'POST',
        body: { message: message.trim(), photoIds: photos.map((p) => p.id) },
      }),
    onSuccess: (c) => {
      qc.setQueryData(key, c);
      void qc.invalidateQueries({ queryKey: ['assistant-threads', tenantId] });
      setMessage('');
      setPhotos([]);
      setError(null);
    },
    onError: (e) => setError(aiErrorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: () => api(`/assistant/conversations/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['assistant-threads', tenantId] });
      router.push('/ai/assistant');
    },
    onError: (e) => setError(errorMessage(e)),
  });

  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const c = doc.data;
  const about = [
    c.context.batch ? `batch ${c.context.batch.number} (${c.context.batch.listingName})` : null,
    c.context.tank ? `tank ${c.context.tank.code}` : null,
    c.context.species ? c.context.species.scientificName : null,
    c.context.branch ? `prices at branch ${c.context.branch.code}` : null,
  ].filter(Boolean);
  const photosOf = (i: number) => (c.messages[i - 1]?.role === 'user' ? c.messages[i - 1]!.photos : []);

  return (
    <>
      <BackLink href="/ai/assistant">AI assistant</BackLink>
      <PageHeader
        title={c.title}
        description={`${ASSISTANTS[c.assistant].name}${about.length ? ` about ${about.join(', ')}` : ''}. Only you can see this conversation; it is deleted on ${formatDate(c.expiresAt)} unless you add to it.`}
        actions={
          <Button
            variant="secondary"
            busy={remove.isPending}
            onClick={() => {
              if (window.confirm('Delete this conversation and its photos now?')) remove.mutate();
            }}
          >
            Delete conversation
          </Button>
        }
      />
      <div className="space-y-4">
        {!c.businessDocuments && c.assistant !== 'business' && (
          <Alert kind="info">
            Your own knowledge documents are not part of this plan, so only published ABOS knowledge and your
            records are used.
          </Alert>
        )}
        {c.messages.map((m, i) =>
          m.role === 'user' ? (
            <div key={m.id} className="ml-auto max-w-2xl rounded-lg bg-brand-50 px-4 py-3 text-sm">
              <p className="whitespace-pre-line">{m.text}</p>
              {m.photos.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {m.photos.map((p, n) =>
                    p.url ? (
                      <img
                        key={p.id}
                        src={p.url}
                        alt={`Photo ${n + 1}`}
                        className="size-20 rounded-md border border-line object-cover"
                      />
                    ) : (
                      <span key={p.id} className="text-xs text-ink-muted">
                        Photo {n + 1} deleted
                      </span>
                    ),
                  )}
                </div>
              )}
              <p className="mt-1 text-right text-xs text-ink-muted">{formatDateTime(m.createdAt)}</p>
            </div>
          ) : (
            <Card key={m.id}>
              <AssistantAnswer message={m} photos={photosOf(i)} conversationId={c.id} />
              {m.proposal && (
                <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-line p-2 text-sm">
                  <span>A health observation was proposed:</span>
                  <Link
                    href={`/ai/proposals/${m.proposal.id}`}
                    className="font-medium text-brand-700 hover:underline"
                  >
                    {m.proposal.number}
                  </Link>
                  <Badge tone={PROPOSAL_STATUS[m.proposal.status].tone}>
                    {PROPOSAL_STATUS[m.proposal.status].label}
                  </Badge>
                  {m.proposal.status === 'pending' && (
                    <span className="text-xs text-ink-muted">
                      A person with permission to record health observations confirms it.
                    </span>
                  )}
                </div>
              )}
              <Feedback message={m} queryKey={key} />
            </Card>
          ),
        )}

        {c.canReply ? (
          <Card title="Ask a follow-up">
            <div className="space-y-3">
              <Field label="Your message">
                <Textarea
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  maxLength={ASSISTANT_MESSAGE_MAX_CHARS}
                  rows={3}
                />
              </Field>
              {c.assistant === 'health' && (
                <AssistantPhotos photos={photos} onChange={setPhotos} onError={setError} />
              )}
              {error && <Alert>{error}</Alert>}
              <Button
                busy={send.isPending}
                disabled={message.trim().length === 0}
                onClick={() => send.mutate()}
              >
                Send
              </Button>
            </div>
          </Card>
        ) : (
          <Alert kind="info">
            This conversation is full.{' '}
            <Link href="/ai/assistant" className="font-medium underline">
              Start a new one
            </Link>{' '}
            to ask more.
          </Alert>
        )}
      </div>
    </>
  );
}

function Feedback({ message, queryKey }: { message: AssistantMessage; queryKey: unknown[] }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const rate = useMutation({
    mutationFn: (rating: 'helpful' | 'not_helpful') =>
      api(`/ai/requests/${message.aiRequestId}/feedback`, {
        method: 'POST',
        body: { rating, comment: null },
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey }),
    onError: (e) => setError(errorMessage(e)),
  });
  if (!message.aiRequestId) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-2 text-xs text-ink-muted">
      {message.feedback ? (
        <span>You rated this answer {message.feedback === 'helpful' ? 'helpful' : 'not helpful'}.</span>
      ) : (
        <>
          <span>Was this helpful?</span>
          <button
            type="button"
            aria-label="Helpful"
            disabled={rate.isPending}
            onClick={() => rate.mutate('helpful')}
            className="rounded p-1 hover:bg-canvas hover:text-ink"
          >
            <ThumbsUp className="size-4" aria-hidden />
          </button>
          <button
            type="button"
            aria-label="Not helpful"
            disabled={rate.isPending}
            onClick={() => rate.mutate('not_helpful')}
            className="rounded p-1 hover:bg-canvas hover:text-ink"
          >
            <ThumbsDown className="size-4" aria-hidden />
          </button>
        </>
      )}
      {message.model && <span className="ml-auto">{message.model}</span>}
      {error && <span className="text-danger">{error}</span>}
    </div>
  );
}
