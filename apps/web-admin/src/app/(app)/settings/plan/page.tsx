'use client';

import { FEATURES, type Plan, type SubscriptionView } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { Check, Minus } from 'lucide-react';
import { Alert, Badge, Card, Loading, PageHeader, Table, Td } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { daysUntil, formatDate, formatMoney } from '@/lib/format';

const STATE: Record<
  SubscriptionView['state'],
  { label: string; tone: 'success' | 'brand' | 'warn' | 'danger' | 'neutral' }
> = {
  trialing: { label: 'Free trial', tone: 'brand' },
  active: { label: 'Active', tone: 'success' },
  past_due: { label: 'Payment overdue', tone: 'warn' },
  expired: { label: 'Expired', tone: 'danger' },
  canceled: { label: 'Canceled', tone: 'danger' },
  none: { label: 'No subscription', tone: 'neutral' },
};

function UsageBar({ used, limit }: { used: number; limit: number | null }) {
  if (limit === null) return <span className="text-sm text-ink-muted">{used} used · unlimited</span>;
  const pct = limit === 0 ? 100 : Math.min(100, Math.round((used / limit) * 100));
  return (
    <div className="min-w-48">
      <div className="mb-1 text-sm">
        {used} of {limit}
      </div>
      <div
        className="h-2 rounded-full bg-canvas"
        role="progressbar"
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

export default function PlanPage() {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const sub = useQuery({
    queryKey: ['subscription', tenantId],
    queryFn: () => api<SubscriptionView>('/subscription'),
  });
  const plans = useQuery({
    queryKey: ['plans'],
    queryFn: () => api<{ items: Plan[] }>('/plans', { tenant: false }),
  });

  if (sub.isLoading) return <Loading />;
  if (sub.isError || !sub.data) return <Alert>{errorMessage(sub.error)}</Alert>;
  const s = sub.data;
  const state = STATE[s.state];

  return (
    <>
      <PageHeader
        title="Plan and usage"
        description="What this business's plan includes, and how much of it is in use."
      />
      <div className="space-y-6">
        <Card>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-lg font-semibold">{s.plan?.name ?? 'No plan'}</h2>
            <Badge tone={state.tone}>{state.label}</Badge>
          </div>
          <p className="mt-2 text-sm text-ink-muted">
            {s.state === 'trialing' &&
              s.trialEndsAt &&
              `The free trial ends on ${formatDate(s.trialEndsAt)} (${daysUntil(s.trialEndsAt)} days left).`}
            {s.state === 'active' &&
              s.currentPeriodEnd &&
              `Paid through ${formatDate(s.currentPeriodEnd)}, billed ${s.billingCycle}.`}
            {s.state === 'past_due' &&
              'The last payment is overdue. Modules stay on for a short grace period.'}
            {(s.state === 'expired' || s.state === 'canceled') &&
              'Modules are switched off. Your data is kept, and settings and people still work.'}
          </p>
          <p className="mt-3 text-sm text-ink-muted">
            To change plans or pay, contact ABOS support. Online payment is not available yet.
          </p>
        </Card>

        <Card title="Limits">
          <Table head={['', 'Usage']}>
            {s.usage.map((u) => (
              <tr key={u.key}>
                <Td className="font-medium">{u.name}</Td>
                <Td>
                  <UsageBar used={u.used} limit={u.limit} />
                </Td>
              </tr>
            ))}
          </Table>
        </Card>

        <Card
          title="Compare plans"
          description="Features marked in each plan. Prices are shown once they are set."
        >
          {plans.isLoading ? (
            <Loading />
          ) : (
            <Table head={['', ...(plans.data?.items.map((p) => p.name) ?? [])]}>
              <tr>
                <Td className="font-medium">Price</Td>
                {plans.data?.items.map((p) => (
                  <Td key={p.id}>
                    {p.monthlyPrice !== null ? (
                      `${formatMoney(p.monthlyPrice, p.currency)} / month`
                    ) : (
                      <span className="text-ink-faint">Ask us</span>
                    )}
                  </Td>
                ))}
              </tr>
              {Object.entries(FEATURES).map(([key, f]) => (
                <tr key={key}>
                  <Td>{f.name}</Td>
                  {plans.data?.items.map((p) => {
                    const on = p.entitlements.find((e) => e.key === key)?.enabled;
                    return (
                      <Td key={p.id}>
                        {on ? (
                          <Check className="size-4 text-success" aria-label="Included" />
                        ) : (
                          <Minus className="size-4 text-ink-faint" aria-label="Not included" />
                        )}
                      </Td>
                    );
                  })}
                </tr>
              ))}
              {s.usage.map((u) => (
                <tr key={u.key}>
                  <Td>{u.name}</Td>
                  {plans.data?.items.map((p) => {
                    const lim = p.entitlements.find((e) => e.key === u.key);
                    return <Td key={p.id}>{lim === undefined ? 0 : (lim.limitValue ?? 'Unlimited')}</Td>;
                  })}
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}
