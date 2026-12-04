'use client';

import { FEATURES, LIMITS, type Plan, type PlatformTenantDetail, type SupportAccess } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Minus } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Table,
  Td,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime } from '@/lib/format';
import { STATE_TONE, usePlatformPermissions } from '@/lib/platform';

/** <input type="date"> value ↔ ISO timestamp (end of that day in UTC is not needed: dates are whole days). */
const toDateInput = (iso: string | null) => (iso ? iso.slice(0, 10) : '');
const fromDateInput = (v: string) => (v ? new Date(`${v}T23:59:59Z`).toISOString() : null);

const KEY_NAMES: Record<string, string> = Object.fromEntries([
  ...Object.entries(FEATURES).map(([k, f]) => [k, f.name]),
  ...Object.entries(LIMITS).map(([k, l]) => [k, l.name]),
]);

export default function PlatformTenantPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const perms = usePlatformPermissions();
  const key = ['platform-tenant', id];
  const detail = useQuery({
    queryKey: key,
    queryFn: () => api<PlatformTenantDetail>(`/platform/tenants/${id}`, { tenant: false }),
  });
  const plans = useQuery({
    queryKey: ['platform-plans'],
    queryFn: () => api<{ items: Plan[] }>('/platform/plans', { tenant: false }),
  });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const done = (d: PlatformTenantDetail | void, message: string) => {
    if (d) qc.setQueryData(key, d);
    else void qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: ['platform-tenants'] });
    setError(null);
    setNotice(message);
  };
  const fail = (e: unknown) => {
    setNotice(null);
    setError(errorMessage(e));
  };

  if (detail.isLoading) return <Loading />;
  if (detail.isError || !detail.data) return <Alert>{errorMessage(detail.error)}</Alert>;
  const d = detail.data;

  return (
    <>
      <Link
        href="/platform"
        className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink"
      >
        <ArrowLeft className="size-4" aria-hidden /> Tenants
      </Link>
      <PageHeader
        title={d.tenant.name}
        description={`${d.tenant.slug} · ${d.tenant.country} · created ${formatDate(d.tenant.createdAt)} · owner ${
          d.tenant.owner ? `${d.tenant.owner.name} <${d.tenant.owner.email}>` : 'none'
        }`}
        actions={
          <div className="flex gap-2">
            {d.tenant.status === 'suspended' && <Badge tone="danger">suspended</Badge>}
            <Badge tone={STATE_TONE[d.tenant.subscriptionState]}>
              {d.tenant.subscriptionState.replace('_', ' ')}
            </Badge>
          </div>
        }
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        <div className="grid gap-6 lg:grid-cols-2">
          <Card title="Usage">
            <Table head={['Limit', 'Used', 'Allowed']}>
              {d.usage.map((u) => (
                <tr key={u.key}>
                  <Td>{u.name}</Td>
                  <Td>{u.used}</Td>
                  <Td>{u.limit ?? 'Unlimited'}</Td>
                </tr>
              ))}
            </Table>
          </Card>
          <Card title="Features now">
            <ul className="grid grid-cols-1 gap-1 text-sm sm:grid-cols-2">
              {d.features.map((f) => (
                <li key={f.key} className="flex items-center gap-2">
                  {f.enabled ? (
                    <Check className="size-4 text-success" aria-label="On" />
                  ) : (
                    <Minus className="size-4 text-ink-faint" aria-label="Off" />
                  )}
                  {KEY_NAMES[f.key] ?? f.key}
                </li>
              ))}
            </ul>
          </Card>
        </div>
        {perms.has('platform.subscriptions.manage') && (
          <SubscriptionCard detail={d} plans={plans.data?.items ?? []} onDone={done} onError={fail} />
        )}
        <OverridesCard
          detail={d}
          canManage={perms.has('platform.subscriptions.manage')}
          onDone={done}
          onError={fail}
        />
        {perms.has('platform.support.access') && <SupportCard tenantId={d.tenant.id} onError={fail} />}
        {perms.has('platform.tenants.manage') && <SuspendCard detail={d} onDone={done} onError={fail} />}
      </div>
    </>
  );
}

interface Props {
  detail: PlatformTenantDetail;
  onDone: (d: PlatformTenantDetail | void, message: string) => void;
  onError: (e: unknown) => void;
}

function SubscriptionCard({ detail: d, plans, onDone, onError }: Props & { plans: Plan[] }) {
  const s = d.subscription;
  const initial = () => ({
    planId: s?.planId ?? '',
    status: s?.status ?? 'trialing',
    billingCycle: s?.billingCycle ?? 'monthly',
    trialEndsAt: toDateInput(s?.trialEndsAt ?? null),
    currentPeriodEnd: toDateInput(s?.currentPeriodEnd ?? null),
    note: '',
  });
  const [form, setForm] = useState(initial);
  useEffect(() => setForm(initial()), [d]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: () =>
      api<PlatformTenantDetail>(`/platform/tenants/${d.tenant.id}/subscription`, {
        method: 'PATCH',
        tenant: false,
        body: {
          planId: form.planId,
          status: form.status,
          billingCycle: form.billingCycle,
          trialEndsAt: fromDateInput(form.trialEndsAt),
          currentPeriodEnd: fromDateInput(form.currentPeriodEnd),
          note: form.note,
        },
      }),
    onSuccess: (x) => onDone(x, 'Subscription updated. The business sees this in its audit log.'),
    onError,
  });
  if (!s) return <Card title="Subscription">This tenant has no subscription.</Card>;
  return (
    <Card
      title="Subscription"
      description="Record a payment by setting the status to active and the paid-through date."
    >
      <form
        className="grid gap-4 sm:grid-cols-3"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Plan">
          <Select value={form.planId} onChange={(e) => setForm({ ...form, planId: e.target.value })}>
            {plans
              .filter((p) => p.status === 'active' || p.id === s.planId)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {!p.isPublic && ' (hidden)'}
                </option>
              ))}
          </Select>
        </Field>
        <Field label="Status">
          <Select
            value={form.status}
            onChange={(e) => setForm({ ...form, status: e.target.value as 'active' })}
          >
            <option value="trialing">Trial</option>
            <option value="active">Active (paid)</option>
            <option value="past_due">Past due</option>
            <option value="canceled">Canceled</option>
          </Select>
        </Field>
        <Field label="Billing">
          <Select
            value={form.billingCycle}
            onChange={(e) => setForm({ ...form, billingCycle: e.target.value as 'monthly' })}
          >
            <option value="monthly">Monthly</option>
            <option value="annual">Annual</option>
          </Select>
        </Field>
        <Field label="Trial ends">
          <Input
            type="date"
            value={form.trialEndsAt}
            onChange={(e) => setForm({ ...form, trialEndsAt: e.target.value })}
          />
        </Field>
        <Field label="Paid through">
          <Input
            type="date"
            value={form.currentPeriodEnd}
            onChange={(e) => setForm({ ...form, currentPeriodEnd: e.target.value })}
          />
        </Field>
        <Field label="Note (required)" hint="e.g. the payment reference">
          <Input
            value={form.note}
            onChange={(e) => setForm({ ...form, note: e.target.value })}
            required
            minLength={3}
            maxLength={500}
          />
        </Field>
        <div>
          <Button type="submit" busy={save.isPending}>
            Save subscription
          </Button>
        </div>
      </form>
    </Card>
  );
}

function OverridesCard({ detail: d, canManage, onDone, onError }: Props & { canManage: boolean }) {
  const [form, setForm] = useState({ key: 'branches', value: '', expiresAt: '', note: '' });
  const isLimit = Object.hasOwn(LIMITS, form.key);
  const add = useMutation({
    mutationFn: () =>
      api<PlatformTenantDetail>(`/platform/tenants/${d.tenant.id}/overrides`, {
        method: 'POST',
        tenant: false,
        body: {
          key: form.key,
          enabled: isLimit ? null : form.value === 'on',
          limitValue: isLimit ? (form.value === '' ? null : Number(form.value)) : null,
          expiresAt: fromDateInput(form.expiresAt),
          note: form.note,
        },
      }),
    onSuccess: (x) => {
      setForm({ ...form, value: '', note: '' });
      onDone(x, 'Override saved.');
    },
    onError,
  });
  const remove = useMutation({
    mutationFn: (overrideId: string) =>
      api<void>(`/platform/overrides/${overrideId}`, { method: 'DELETE', tenant: false }),
    onSuccess: () => onDone(undefined, 'Override removed.'),
    onError,
  });
  return (
    <Card
      title="Overrides and add-ons"
      description="Exceptions to the plan for this tenant. A limit override sets the new total."
    >
      {d.overrides.length === 0 ? (
        <p className="mb-4 text-sm text-ink-muted">None.</p>
      ) : (
        <div className="mb-4">
          <Table head={['', 'Value', 'Until', 'Note', '']}>
            {d.overrides.map((o) => (
              <tr key={o.id}>
                <Td>{KEY_NAMES[o.key] ?? o.key}</Td>
                <Td>{o.enabled !== null ? (o.enabled ? 'On' : 'Off') : (o.limitValue ?? 'Unlimited')}</Td>
                <Td>{o.expiresAt ? formatDate(o.expiresAt) : 'No end'}</Td>
                <Td className="text-ink-muted">{o.note}</Td>
                <Td className="text-right">
                  {canManage && (
                    <Button variant="ghost" onClick={() => remove.mutate(o.id)}>
                      Remove
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        </div>
      )}
      {canManage && (
        <form
          className="grid items-end gap-3 sm:grid-cols-[1fr_140px_160px_1fr_auto]"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            add.mutate();
          }}
        >
          <Field label="Feature or limit">
            <Select value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value, value: '' })}>
              <optgroup label="Limits">
                {Object.entries(LIMITS).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Features">
                {Object.entries(FEATURES).map(([k, f]) => (
                  <option key={k} value={k}>
                    {f.name}
                  </option>
                ))}
              </optgroup>
            </Select>
          </Field>
          {isLimit ? (
            <Field label="New total" hint="Empty: unlimited">
              <Input
                type="number"
                min={0}
                value={form.value}
                onChange={(e) => setForm({ ...form, value: e.target.value })}
              />
            </Field>
          ) : (
            <Field label="Value">
              <Select
                value={form.value || 'on'}
                onChange={(e) => setForm({ ...form, value: e.target.value })}
              >
                <option value="on">On</option>
                <option value="off">Off</option>
              </Select>
            </Field>
          )}
          <Field label="Until" hint="Empty: no end">
            <Input
              type="date"
              value={form.expiresAt}
              onChange={(e) => setForm({ ...form, expiresAt: e.target.value })}
            />
          </Field>
          <Field label="Note (required)">
            <Input
              value={form.note}
              onChange={(e) => setForm({ ...form, note: e.target.value })}
              required
              minLength={3}
            />
          </Field>
          <Button type="submit" variant="secondary" busy={add.isPending}>
            Save
          </Button>
        </form>
      )}
    </Card>
  );
}

function SupportCard({ tenantId, onError }: { tenantId: string; onError: (e: unknown) => void }) {
  const auth = useAuth();
  const router = useRouter();
  const [form, setForm] = useState({ reason: '', minutes: '60' });
  const [grant, setGrant] = useState<SupportAccess | null>(null);
  const open = useMutation({
    mutationFn: () =>
      api<SupportAccess>(`/platform/tenants/${tenantId}/support-access`, {
        method: 'POST',
        tenant: false,
        body: { reason: form.reason, minutes: Number(form.minutes) },
      }),
    onSuccess: setGrant,
    onError,
  });
  return (
    <Card
      title="Support access"
      description="Opens this business read-only for a limited time. The business sees who looked, when and why in its audit log."
    >
      {grant ? (
        <div className="space-y-3">
          <Alert kind="success">Access granted until {formatDateTime(grant.expiresAt)}.</Alert>
          <Button
            onClick={async () => {
              await auth.selectTenant(tenantId);
              router.push('/dashboard');
            }}
          >
            Open the business (read-only)
          </Button>
        </div>
      ) : (
        <form
          className="grid items-end gap-3 sm:grid-cols-[1fr_140px_auto]"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            open.mutate();
          }}
        >
          <Field label="Reason (required)">
            <Input
              value={form.reason}
              onChange={(e) => setForm({ ...form, reason: e.target.value })}
              required
              minLength={3}
            />
          </Field>
          <Field label="For">
            <Select value={form.minutes} onChange={(e) => setForm({ ...form, minutes: e.target.value })}>
              <option value="15">15 minutes</option>
              <option value="60">1 hour</option>
              <option value="120">2 hours</option>
              <option value="240">4 hours</option>
            </Select>
          </Field>
          <Button type="submit" busy={open.isPending}>
            Grant access
          </Button>
        </form>
      )}
    </Card>
  );
}

function SuspendCard({ detail: d, onDone, onError }: Props) {
  const [reason, setReason] = useState('');
  const suspended = d.tenant.status === 'suspended';
  const act = useMutation({
    mutationFn: () =>
      api<PlatformTenantDetail>(`/platform/tenants/${d.tenant.id}/${suspended ? 'reactivate' : 'suspend'}`, {
        method: 'POST',
        tenant: false,
        body: suspended ? undefined : { reason },
      }),
    onSuccess: (x) => {
      setReason('');
      onDone(
        x,
        suspended ? 'Tenant reactivated.' : 'Tenant suspended. Its members are signed out of it at once.',
      );
    },
    onError,
  });
  return (
    <Card title={suspended ? 'Reactivate' : 'Suspend'}>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          act.mutate();
        }}
      >
        {!suspended && (
          <Field label="Reason (required)">
            <Input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              required
              minLength={3}
              className="w-80"
            />
          </Field>
        )}
        <Button type="submit" variant={suspended ? 'primary' : 'danger'} busy={act.isPending}>
          {suspended ? 'Reactivate tenant' : 'Suspend tenant'}
        </Button>
      </form>
    </Card>
  );
}
