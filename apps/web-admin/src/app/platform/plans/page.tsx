'use client';

import { FEATURES, LIMITS, type Plan } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { formatMoney, moneyInput, parseMoney } from '@/lib/format';
import { usePlatformPermissions } from '@/lib/platform';

interface Draft {
  code: string;
  name: string;
  description: string;
  monthlyPrice: string;
  annualPrice: string;
  trialDays: string;
  sortOrder: string;
  isPublic: boolean;
  features: Record<string, boolean>;
  /** Empty string: unlimited. */
  limits: Record<string, string>;
}

function toDraft(p: Plan | null): Draft {
  const ent = new Map((p?.entitlements ?? []).map((e) => [e.key, e]));
  return {
    code: p?.code ?? '',
    name: p?.name ?? '',
    description: p?.description ?? '',
    monthlyPrice: moneyInput(p?.monthlyPrice),
    annualPrice: moneyInput(p?.annualPrice),
    trialDays: String(p?.trialDays ?? 14),
    sortOrder: String(p?.sortOrder ?? 100),
    isPublic: p?.isPublic ?? true,
    features: Object.fromEntries(Object.keys(FEATURES).map((k) => [k, ent.get(k)?.enabled ?? false])),
    limits: Object.fromEntries(
      Object.keys(LIMITS).map((k) => {
        const e = ent.get(k);
        return [k, e ? (e.limitValue === null ? '' : String(e.limitValue)) : '0'];
      }),
    ),
  };
}

/** Throws a readable message when a price is not a valid amount. */
function price(text: string, label: string): number | null {
  if (!text.trim()) return null;
  const v = parseMoney(text);
  if (v === null) throw new Error(`${label} is not a valid amount.`);
  return v;
}

function toBody(d: Draft) {
  return {
    name: d.name,
    description: d.description.trim() || null,
    monthlyPrice: price(d.monthlyPrice, 'The monthly price'),
    annualPrice: price(d.annualPrice, 'The annual price'),
    trialDays: Number(d.trialDays),
    sortOrder: Number(d.sortOrder),
    isPublic: d.isPublic,
    entitlements: [
      ...Object.entries(d.features)
        .filter(([, on]) => on)
        .map(([key]) => ({ key, enabled: true, limitValue: null })),
      ...Object.entries(d.limits).map(([key, v]) => ({
        key,
        enabled: true,
        limitValue: v === '' ? null : Number(v),
      })),
    ],
  };
}

export default function PlansPage() {
  const qc = useQueryClient();
  const perms = usePlatformPermissions();
  const canManage = perms.has('platform.plans.manage');
  const plans = useQuery({
    queryKey: ['platform-plans'],
    queryFn: () => api<{ items: Plan[] }>('/platform/plans', { tenant: false }),
  });
  const [editing, setEditing] = useState<Plan | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const refresh = (message: string) => {
    setError(null);
    setNotice(message);
    void qc.invalidateQueries({ queryKey: ['platform-plans'] });
  };
  const patch = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
      api<Plan>(`/platform/plans/${id}`, { method: 'PATCH', tenant: false, body }),
    onSuccess: () => refresh('Plan updated.'),
    onError: (e) => setError(errorMessage(e)),
  });

  return (
    <>
      <PageHeader
        title="Plans"
        description="What each plan includes. Changes apply to every business on the plan at once."
        actions={
          canManage &&
          editing === null && (
            <Button
              onClick={() => {
                setNotice(null);
                setEditing('new');
              }}
            >
              New plan
            </Button>
          )
        }
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        {editing !== null && (
          <PlanForm
            plan={editing === 'new' ? null : editing}
            onCancel={() => setEditing(null)}
            onSaved={(message) => {
              setEditing(null);
              refresh(message);
            }}
          />
        )}
        <Card>
          {plans.isLoading ? (
            <Loading />
          ) : plans.isError ? (
            <Alert>{errorMessage(plans.error)}</Alert>
          ) : !plans.data?.items.length ? (
            <EmptyState title="No plans" />
          ) : (
            <Table
              head={[
                'Plan',
                'Monthly',
                'Annual',
                ...Object.values(LIMITS).map((l) => l.name),
                'Features',
                '',
              ]}
            >
              {plans.data.items.map((p) => (
                <tr key={p.id}>
                  <Td>
                    <div className="font-medium">{p.name}</div>
                    <div className="text-xs text-ink-muted">{p.code}</div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {p.trialDefault && <Badge tone="brand">trial plan · {p.trialDays} days</Badge>}
                      {!p.isPublic && <Badge tone="neutral">hidden</Badge>}
                      {p.status === 'archived' && <Badge tone="neutral">archived</Badge>}
                    </div>
                  </Td>
                  <Td>
                    {p.monthlyPrice === null ? (
                      <span className="text-ink-faint">Not set</span>
                    ) : (
                      formatMoney(p.monthlyPrice, p.currency)
                    )}
                  </Td>
                  <Td>
                    {p.annualPrice === null ? (
                      <span className="text-ink-faint">Not set</span>
                    ) : (
                      formatMoney(p.annualPrice, p.currency)
                    )}
                  </Td>
                  {Object.keys(LIMITS).map((k) => {
                    const e = p.entitlements.find((x) => x.key === k);
                    return <Td key={k}>{e === undefined ? 0 : (e.limitValue ?? 'Unlimited')}</Td>;
                  })}
                  <Td>
                    {p.entitlements.filter((e) => e.enabled && Object.hasOwn(FEATURES, e.key)).length} of{' '}
                    {Object.keys(FEATURES).length}
                  </Td>
                  <Td className="text-right">
                    {canManage && (
                      <div className="flex flex-wrap justify-end gap-2">
                        <Button
                          variant="secondary"
                          onClick={() => {
                            setNotice(null);
                            setEditing(p);
                          }}
                        >
                          Edit
                        </Button>
                        {!p.trialDefault && p.status === 'active' && (
                          <Button
                            variant="ghost"
                            onClick={() => patch.mutate({ id: p.id, body: { trialDefault: true } })}
                          >
                            Use for trials
                          </Button>
                        )}
                        {!p.trialDefault && (
                          <Button
                            variant="ghost"
                            onClick={() =>
                              patch.mutate({
                                id: p.id,
                                body: { status: p.status === 'active' ? 'archived' : 'active' },
                              })
                            }
                          >
                            {p.status === 'active' ? 'Archive' : 'Restore'}
                          </Button>
                        )}
                      </div>
                    )}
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

function PlanForm({
  plan,
  onCancel,
  onSaved,
}: {
  plan: Plan | null;
  onCancel: () => void;
  onSaved: (message: string) => void;
}) {
  const [d, setD] = useState<Draft>(() => toDraft(plan));
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => {
      const body = toBody(d);
      return plan
        ? api<Plan>(`/platform/plans/${plan.id}`, { method: 'PATCH', tenant: false, body })
        : api<Plan>('/platform/plans', { method: 'POST', tenant: false, body: { ...body, code: d.code } });
    },
    onSuccess: () => onSaved(plan ? 'Plan saved.' : 'Plan created.'),
    onError: (e) => setError(e instanceof Error && !('code' in e) ? e.message : errorMessage(e)),
  });

  return (
    <Card
      title={plan ? `Edit ${plan.name}` : 'New plan'}
      description="Prices are in pesos. Leave a price empty until it is decided."
    >
      <form
        className="space-y-6"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-3">
          {!plan && (
            <Field label="Code" hint="Lowercase, e.g. growth">
              <Input
                value={d.code}
                onChange={(e) => setD({ ...d, code: e.target.value })}
                required
                pattern="[a-z][a-z0-9_]{1,39}"
              />
            </Field>
          )}
          <Field label="Name">
            <Input
              value={d.name}
              onChange={(e) => setD({ ...d, name: e.target.value })}
              required
              maxLength={80}
            />
          </Field>
          <Field label="Description">
            <Input
              value={d.description}
              onChange={(e) => setD({ ...d, description: e.target.value })}
              maxLength={500}
            />
          </Field>
          <Field label="Monthly price">
            <Input
              inputMode="decimal"
              value={d.monthlyPrice}
              onChange={(e) => setD({ ...d, monthlyPrice: e.target.value })}
            />
          </Field>
          <Field label="Annual price">
            <Input
              inputMode="decimal"
              value={d.annualPrice}
              onChange={(e) => setD({ ...d, annualPrice: e.target.value })}
            />
          </Field>
          <Field label="Trial days">
            <Input
              type="number"
              min={0}
              max={90}
              value={d.trialDays}
              onChange={(e) => setD({ ...d, trialDays: e.target.value })}
              required
            />
          </Field>
          <Field label="Sort order">
            <Input
              type="number"
              min={0}
              max={10000}
              value={d.sortOrder}
              onChange={(e) => setD({ ...d, sortOrder: e.target.value })}
              required
            />
          </Field>
        </div>
        <Checkbox
          label="Shown to businesses"
          description="Hidden plans can still be assigned from a tenant's page."
          checked={d.isPublic}
          onChange={(e) => setD({ ...d, isPublic: e.target.checked })}
        />
        <fieldset>
          <legend className="mb-2 text-sm font-semibold">Limits</legend>
          <div className="grid gap-4 sm:grid-cols-3">
            {Object.entries(LIMITS).map(([k, l]) => (
              <Field key={k} label={l.name} hint="Empty: unlimited">
                <Input
                  type="number"
                  min={0}
                  value={d.limits[k] ?? ''}
                  onChange={(e) => setD({ ...d, limits: { ...d.limits, [k]: e.target.value } })}
                />
              </Field>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="mb-2 text-sm font-semibold">Features</legend>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {Object.entries(FEATURES).map(([k, f]) => (
              <Checkbox
                key={k}
                label={f.name}
                checked={d.features[k] ?? false}
                onChange={(e) => setD({ ...d, features: { ...d.features, [k]: e.target.checked } })}
              />
            ))}
          </div>
        </fieldset>
        <div className="flex gap-2">
          <Button type="submit" busy={save.isPending}>
            {plan ? 'Save plan' : 'Create plan'}
          </Button>
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
