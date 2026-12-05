'use client';

import type { AiRequestView, AiUsage } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Loading,
  PageHeader,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime } from '@/lib/format';

const STATUS: Record<AiRequestView['status'], { label: string; tone: 'success' | 'warn' | 'danger' }> = {
  succeeded: { label: 'Succeeded', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  refused: { label: 'Refused', tone: 'warn' },
  invalid_output: { label: 'Invalid output', tone: 'warn' },
};

const credits = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 2 });

function CreditMeter({ used, limit }: { used: number; limit: number | null }) {
  if (limit === null) return <p className="text-sm">{credits(used)} credits used · unlimited</p>;
  const pct = limit === 0 ? 100 : Math.min(100, Math.round((used / limit) * 100));
  return (
    <div className="max-w-md">
      <div className="mb-1 text-sm">
        {credits(used)} of {limit.toLocaleString()} credits used
      </div>
      <div
        className="h-2 rounded-full bg-canvas"
        role="progressbar"
        aria-label="AI credits used"
        aria-valuenow={used}
        aria-valuemin={0}
        aria-valuemax={limit}
      >
        <div
          className={`h-2 rounded-full ${pct >= 100 ? 'bg-danger' : pct >= 80 ? 'bg-warn' : 'bg-brand-600'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

/**
 * Settings › AI (Milestone 8a): the month's AI credits, the business's AI switch, and the log of AI
 * requests with a rating for each answer. Members without ai.usage.read see their own requests.
 */
export default function AiSettingsPage() {
  const auth = useAuth();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const canUsage = auth.can('ai.usage.read') || auth.can('ai.settings.manage') || auth.can('billing.read');
  const canManage = auth.can('ai.settings.manage');
  const usage = useQuery({
    queryKey: ['ai-usage', tenantId],
    queryFn: () => api<AiUsage>('/ai/usage'),
    enabled: canUsage,
  });
  const settings = useQuery({
    queryKey: ['ai-settings', tenantId],
    queryFn: () => api<{ enabled: boolean }>('/ai/settings'),
  });
  const [error, setError] = useState<string | null>(null);
  const toggle = useMutation({
    mutationFn: (enabled: boolean) =>
      api<{ enabled: boolean }>('/ai/settings', { method: 'PATCH', body: { enabled } }),
    onSuccess: () => {
      setError(null);
      void qc.invalidateQueries({ queryKey: ['ai-settings'] });
      void qc.invalidateQueries({ queryKey: ['ai-usage'] });
    },
    onError: (e) => setError(failureMessage(e)),
  });

  const u = usage.data;
  return (
    <>
      <PageHeader
        title="AI"
        description="AI features run on monthly credits from your plan (one credit is about US$0.01 of model cost). AI never changes your records by itself: it proposes, and a person confirms."
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        <Card title="This business">
          {settings.isLoading ? (
            <Loading />
          ) : settings.isError ? (
            <Alert>{errorMessage(settings.error)}</Alert>
          ) : (
            <div className="space-y-4">
              <Checkbox
                label="Use AI features"
                description="When off, no AI request runs for anyone in this business. Knowledge search still works by words."
                checked={settings.data?.enabled ?? true}
                disabled={!canManage || toggle.isPending}
                onChange={(e) => toggle.mutate(e.target.checked)}
              />
              {!canManage && (
                <p className="text-xs text-ink-muted">Only members who manage AI settings can change this.</p>
              )}
            </div>
          )}
        </Card>

        {canUsage && (
          <Card
            title="Credits this month"
            description={u ? `${formatDate(u.periodStart)} – ${formatDate(u.periodEnd)}` : undefined}
          >
            {usage.isLoading ? (
              <Loading />
            ) : usage.isError || !u ? (
              <Alert>{errorMessage(usage.error)}</Alert>
            ) : (
              <div className="space-y-4">
                <CreditMeter used={u.creditsUsed} limit={u.creditLimit} />
                {u.creditLimit === 0 && (
                  <p className="text-sm text-ink-muted">
                    This plan has no AI credits. See Plan and usage to change plans.
                  </p>
                )}
                {!u.providers.embeddings && (
                  <Alert kind="info">
                    Meaning search is not set up on this server yet, so knowledge search works by words only.
                  </Alert>
                )}
                {u.disabledFeatures.length > 0 && (
                  <Alert kind="info">Switched off by ABOS for now: {u.disabledFeatures.join(', ')}.</Alert>
                )}
                {u.byFeature.length > 0 && (
                  <Table head={['Feature', 'Requests', 'Credits']}>
                    {u.byFeature.map((f) => (
                      <tr key={f.feature}>
                        <Td>{f.name}</Td>
                        <Td>{f.requests}</Td>
                        <Td>{credits(f.credits)}</Td>
                      </tr>
                    ))}
                  </Table>
                )}
              </div>
            )}
          </Card>
        )}

        <RequestLog own={!auth.can('ai.usage.read')} />
      </div>
    </>
  );
}

function RequestLog({ own }: { own: boolean }) {
  const auth = useAuth();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const log = useQuery({
    queryKey: ['ai-requests', tenantId, cursor],
    queryFn: () =>
      api<{ items: AiRequestView[]; nextCursor: string | null }>('/ai/requests', {
        query: { cursor, limit: 50 },
      }),
  });
  const [error, setError] = useState<string | null>(null);
  const rate = useMutation({
    mutationFn: ({ id, rating }: { id: string; rating: 'helpful' | 'not_helpful' }) =>
      api<AiRequestView>(`/ai/requests/${id}/feedback`, { method: 'POST', body: { rating } }),
    onSuccess: () => {
      setError(null);
      void qc.invalidateQueries({ queryKey: ['ai-requests'] });
    },
    onError: (e) => setError(failureMessage(e)),
  });
  const items = log.data?.items ?? [];

  return (
    <Card
      title="AI requests"
      description={
        own
          ? 'Your own AI requests. Rate an answer to help improve it.'
          : 'Every AI request in this business, with what it cost. Rate an answer to help improve it.'
      }
    >
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      {log.isLoading ? (
        <Loading />
      ) : log.isError ? (
        <Alert>{errorMessage(log.error)}</Alert>
      ) : items.length === 0 ? (
        <EmptyState title="No AI requests yet" />
      ) : (
        <>
          <Table head={['When', 'Feature', 'Who', 'Status', 'Credits', 'Rating']}>
            {items.map((r) => (
              <tr key={r.id}>
                <Td className="whitespace-nowrap">{formatDateTime(r.createdAt)}</Td>
                <Td>
                  {r.featureName}
                  <div className="text-xs text-ink-muted">{r.model}</div>
                </Td>
                <Td>{r.userName ?? '—'}</Td>
                <Td>
                  <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
                  {r.errorCode && <div className="text-xs text-ink-muted">{r.errorCode}</div>}
                </Td>
                <Td>{credits(r.credits)}</Td>
                <Td>
                  {r.feedback ? (
                    <span className="text-sm">
                      {r.feedback.rating === 'helpful' ? 'Helpful' : 'Not helpful'}
                      {r.feedback.userName && (
                        <span className="text-xs text-ink-muted"> · {r.feedback.userName}</span>
                      )}
                    </span>
                  ) : (
                    <span className="flex gap-1">
                      <Button
                        variant="ghost"
                        aria-label="Helpful"
                        disabled={rate.isPending}
                        onClick={() => rate.mutate({ id: r.id, rating: 'helpful' })}
                      >
                        <ThumbsUp className="size-4" aria-hidden />
                      </Button>
                      <Button
                        variant="ghost"
                        aria-label="Not helpful"
                        disabled={rate.isPending}
                        onClick={() => rate.mutate({ id: r.id, rating: 'not_helpful' })}
                      >
                        <ThumbsDown className="size-4" aria-hidden />
                      </Button>
                    </span>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
          <div className="mt-4 flex gap-2">
            {cursor && (
              <Button variant="secondary" onClick={() => setCursor(undefined)}>
                Newest
              </Button>
            )}
            {log.data?.nextCursor && (
              <Button variant="secondary" onClick={() => setCursor(log.data!.nextCursor!)}>
                Older
              </Button>
            )}
          </div>
        </>
      )}
    </Card>
  );
}
