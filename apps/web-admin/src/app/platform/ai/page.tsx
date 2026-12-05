'use client';

import type { AiEvaluationRun, PlatformAiFeature, PlatformAiOverview } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Facts,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { formatDate, formatDateTime } from '@/lib/format';

const credits = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 2 });
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/**
 * The control plane's AI page (ai-and-safety §2 rule 8): which providers are set up, a switch and a
 * model per feature, this month's usage across businesses, the knowledge index and evaluation runs.
 */
export default function PlatformAiPage() {
  const qc = useQueryClient();
  const overview = useQuery({
    queryKey: ['platform-ai'],
    queryFn: () => api<PlatformAiOverview>('/platform/ai', { tenant: false }),
  });
  const evals = useQuery({
    queryKey: ['platform-ai-evaluations'],
    queryFn: () => api<{ items: AiEvaluationRun[] }>('/platform/ai/evaluations', { tenant: false }),
  });
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const update = useMutation({
    mutationFn: ({ feature, body }: { feature: string; body: Record<string, unknown> }) =>
      api<PlatformAiFeature>(`/platform/ai/features/${feature}`, { method: 'PATCH', tenant: false, body }),
    onSuccess: (f) => {
      setError(null);
      setNotice(`Saved ${f.name}.`);
      void qc.invalidateQueries({ queryKey: ['platform-ai'] });
    },
    onError: (e) => setError(failureMessage(e)),
  });
  const reindex = useMutation({
    mutationFn: () =>
      api<{ species: number; chunks: number }>('/platform/ai/knowledge/reindex', {
        method: 'POST',
        tenant: false,
      }),
    onSuccess: (r) => {
      setError(null);
      setNotice(
        `Rebuilt ${r.species} species documents in ${r.chunks} parts. The worker embeds them in the background.`,
      );
      void qc.invalidateQueries({ queryKey: ['platform-ai'] });
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (overview.isLoading) return <Loading />;
  if (overview.isError || !overview.data) return <Alert>{errorMessage(overview.error)}</Alert>;
  const o = overview.data;
  const languageModels = o.models.filter((m) => m.kind === 'language');

  return (
    <>
      <PageHeader
        title="AI"
        description="Model providers, features, usage across businesses and evaluation runs. Credits are model cost in US cents."
      />
      <div className="space-y-6">
        {notice && <Alert kind="success">{notice}</Alert>}
        {error && <Alert>{error}</Alert>}

        <Card
          title="Providers"
          description="Set by server configuration (ANTHROPIC_API_KEY, VOYAGE_API_KEY)."
        >
          <Facts
            items={[
              [
                'Language models (Anthropic)',
                <Badge key="l" tone={o.providers.language ? 'success' : 'neutral'}>
                  {o.providers.language ? 'Configured' : 'Not configured'}
                </Badge>,
              ],
              [
                'Embeddings (Voyage AI)',
                <Badge key="e" tone={o.providers.embeddings ? 'success' : 'neutral'}>
                  {o.providers.embeddings ? `Configured · ${o.providers.embeddingModel}` : 'Not configured'}
                </Badge>,
              ],
            ]}
          />
        </Card>

        <Card title="Features">
          <Table head={['Feature', 'Kind', 'Plan feature', 'Model', 'Effort', 'On']}>
            {o.features.map((f) => (
              <tr key={f.feature}>
                <Td>
                  <span className="font-medium">{f.name}</span>
                  <div className="text-xs text-ink-muted">{f.description}</div>
                </Td>
                <Td>{f.kind}</Td>
                <Td>{f.entitlement ?? 'Any plan with credits'}</Td>
                <Td>
                  {f.kind === 'embedding' ? (
                    <span className="text-xs text-ink-muted">
                      {o.providers.embeddingModel ?? 'Server setting'}
                    </span>
                  ) : (
                    <Select
                      aria-label={`Model for ${f.name}`}
                      value={f.model ?? ''}
                      disabled={update.isPending}
                      onChange={(e) => update.mutate({ feature: f.feature, body: { model: e.target.value } })}
                    >
                      {languageModels
                        .filter((m) => f.kind !== 'vision' || m.vision)
                        .map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label} (${m.inputUsdPerMTok}/${m.outputUsdPerMTok} per M tokens)
                          </option>
                        ))}
                    </Select>
                  )}
                </Td>
                <Td>
                  {f.kind === 'embedding' ? (
                    '—'
                  ) : (
                    <Select
                      aria-label={`Effort for ${f.name}`}
                      value={f.effort ?? ''}
                      disabled={update.isPending}
                      onChange={(e) =>
                        update.mutate({ feature: f.feature, body: { effort: e.target.value || null } })
                      }
                    >
                      <option value="">Default</option>
                      {EFFORTS.map((x) => (
                        <option key={x} value={x}>
                          {x}
                        </option>
                      ))}
                    </Select>
                  )}
                </Td>
                <Td>
                  <Button
                    variant={f.enabled ? 'secondary' : 'primary'}
                    busy={update.isPending && update.variables?.feature === f.feature}
                    onClick={() => update.mutate({ feature: f.feature, body: { enabled: !f.enabled } })}
                  >
                    {f.enabled ? 'Switch off' : 'Switch on'}
                  </Button>
                </Td>
              </tr>
            ))}
          </Table>
        </Card>

        <Card title="This month" description={`Since ${formatDate(o.month.start)} (UTC)`}>
          <Facts
            items={[
              ['Requests', o.month.requests.toLocaleString()],
              ['Failed', o.month.failed.toLocaleString()],
              ['Credits', credits(o.month.credits)],
              ['Cost', `US$${o.month.costUsd.toFixed(2)}`],
            ]}
          />
          <div className="mt-5">
            {o.tenants.length === 0 ? (
              <EmptyState title="No business has used AI this month" />
            ) : (
              <Table head={['Business', 'Requests', 'Credits used', 'Monthly credits']}>
                {o.tenants.map((t) => (
                  <tr key={t.tenantId}>
                    <Td>{t.tenantName}</Td>
                    <Td>{t.requests}</Td>
                    <Td>{credits(t.credits)}</Td>
                    <Td>{t.creditLimit === null ? 'Unlimited' : t.creditLimit.toLocaleString()}</Td>
                  </tr>
                ))}
              </Table>
            )}
          </div>
        </Card>

        <Card
          title="Knowledge index"
          description="Published species become global documents. Rebuild after changing how documents are written."
          actions={
            <Button variant="secondary" busy={reindex.isPending} onClick={() => reindex.mutate()}>
              Rebuild species documents
            </Button>
          }
        >
          <Facts
            items={[
              ['Species documents', o.index.globalDocuments.toLocaleString()],
              ['Business documents', o.index.tenantDocuments.toLocaleString()],
              ['Parts', o.index.chunks.toLocaleString()],
              ['Embedded', o.index.embedded.toLocaleString()],
            ]}
          />
        </Card>

        <Card
          title="Evaluation runs"
          description="Recorded with pnpm ai:evaluate --record. A run below its threshold should block a release."
        >
          {evals.isLoading ? (
            <Loading />
          ) : evals.isError ? (
            <Alert>{errorMessage(evals.error)}</Alert>
          ) : (evals.data?.items.length ?? 0) === 0 ? (
            <EmptyState title="No runs recorded yet" />
          ) : (
            <Table head={['When', 'Suite', 'Model', 'Passed', 'Score', 'Result', 'Commit']}>
              {evals.data!.items.map((r) => (
                <tr key={r.id}>
                  <Td className="whitespace-nowrap">{formatDateTime(r.createdAt)}</Td>
                  <Td>{r.suite}</Td>
                  <Td>{r.model ?? 'Rules'}</Td>
                  <Td>
                    {r.passed} of {r.cases}
                  </Td>
                  <Td>
                    {r.score.toFixed(3)} / {r.threshold}
                  </Td>
                  <Td>
                    <Badge tone={r.ok ? 'success' : 'danger'}>{r.ok ? 'Pass' : 'Below threshold'}</Badge>
                  </Td>
                  <Td className="font-mono text-xs">{r.gitRef ?? '—'}</Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}
