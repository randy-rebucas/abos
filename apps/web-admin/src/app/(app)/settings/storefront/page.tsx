'use client';

import type {
  BulkPublishResult,
  DeliveryZone,
  OnlineMethod,
  StorefrontBranch,
  StorefrontItem,
  StorefrontSettings,
} from '@abos/contracts';
import { BULK_PUBLISH_MAX_ITEMS, ONLINE_METHODS } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { MoreButton } from '@/components/services-common';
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
  Select,
  Table,
  Td,
  Textarea,
} from '@/components/ui';
import { VariantPicker, variantLabel } from '@/components/variant-picker';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatMoney, parseMoney } from '@/lib/format';
import { useOrdersAccess } from '@/lib/orders';
import { useWarehouses } from '@/lib/queries';
import { usePagedList } from '@/lib/services';

const STOREFRONT_URL = (process.env.NEXT_PUBLIC_STOREFRONT_URL ?? 'http://localhost:3220').replace(/\/$/, '');

type Message = { kind: 'error' | 'success'; text: string } | null;

/**
 * The online store (Milestone 11b, ADR-039): whether it is open, how buyers pay (the shop's own
 * PayMongo account; ABOS never holds the money), which branches take orders and from which stock,
 * delivery zones, and which products and livestock listings are sold online.
 */
export default function StorefrontSettingsPage() {
  const access = useOrdersAccess();
  const tenantId = useAuth().tenant?.tenant.id;
  const settings = useQuery({
    queryKey: ['storefront', tenantId, 'settings'],
    queryFn: () => api<StorefrontSettings>('/storefront/settings'),
    enabled: access.settingsRead,
  });

  if (!access.inPlan) return <Alert>The online store is not part of this business&apos;s plan.</Alert>;
  if (!access.settingsRead) return <Alert>Your role does not include the online store.</Alert>;
  if (settings.isLoading) return <Loading />;
  if (settings.isError) return <Alert>{errorMessage(settings.error)}</Alert>;
  const s = settings.data!;
  return (
    <>
      <PageHeader
        title="Online store"
        description="Sell products and livestock online. Buyers pay through your own PayMongo account or at pickup; orders are handed over at the till, which prints the invoice and takes the stock."
      />
      <div className="space-y-6">
        <StoreCard settings={s} canEdit={access.storefront} />
        <PayMongoCard settings={s} canEdit={access.storefront} />
        <BranchesCard canEdit={access.storefront} />
        <ZonesCard canEdit={access.storefront} currency="PHP" />
        <ItemsCard canEdit={access.storefront} />
      </div>
    </>
  );
}

function useSaved() {
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  return (s: StorefrontSettings) => qc.setQueryData(['storefront', tenantId, 'settings'], s);
}

function StoreCard({ settings: s, canEdit }: { settings: StorefrontSettings; canEdit: boolean }) {
  const saved = useSaved();
  const [form, setForm] = useState(() => ({
    enabled: s.enabled,
    displayName: s.displayName,
    tagline: s.tagline ?? '',
    about: s.about ?? '',
    contactEmail: s.contactEmail ?? '',
    contactPhone: s.contactPhone ?? '',
    payAtPickup: s.payAtPickup,
    checkoutHoldMinutes: String(s.checkoutHoldMinutes),
    pickupHoldDays: String(s.pickupHoldDays),
  }));
  const [fee, setFee] = useState(s.feeItem);
  const [message, setMessage] = useState<Message>(null);
  const save = useMutation({
    mutationFn: () =>
      api<StorefrontSettings>('/storefront/settings', {
        method: 'PATCH',
        body: {
          enabled: form.enabled,
          displayName: form.displayName.trim(),
          tagline: form.tagline.trim() || null,
          about: form.about.trim() || null,
          contactEmail: form.contactEmail.trim() || null,
          contactPhone: form.contactPhone.trim() || null,
          payAtPickup: form.payAtPickup,
          checkoutHoldMinutes: Number(form.checkoutHoldMinutes),
          pickupHoldDays: Number(form.pickupHoldDays),
          feeVariantId: fee?.variantId ?? null,
        },
      }),
    onSuccess: (n) => {
      saved(n);
      setMessage({ kind: 'success', text: 'Saved.' });
    },
    onError: (e) => setMessage({ kind: 'error', text: errorMessage(e) }),
  });
  const set = (patch: Partial<typeof form>) => setForm({ ...form, ...patch });
  const link = `${STOREFRONT_URL}/${s.slug}`;
  return (
    <Card
      title="Store"
      description="What buyers see, and how long orders hold their stock."
      actions={s.enabled ? <Badge tone="success">Open</Badge> : <Badge>Closed</Badge>}
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          setMessage(null);
          save.mutate();
        }}
      >
        <p className="text-sm">
          Store address:{' '}
          <a
            href={link}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-brand-700 hover:underline"
          >
            {link}
          </a>
        </p>
        <fieldset disabled={!canEdit} className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Checkbox
              label="The store is open for orders"
              checked={form.enabled}
              onChange={(e) => set({ enabled: e.target.checked })}
            />
          </div>
          <Field label="Store name">
            <Input
              value={form.displayName}
              maxLength={120}
              onChange={(e) => set({ displayName: e.target.value })}
            />
          </Field>
          <Field label="Tagline">
            <Input value={form.tagline} maxLength={160} onChange={(e) => set({ tagline: e.target.value })} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="About the shop">
              <Textarea
                rows={3}
                value={form.about}
                maxLength={2000}
                onChange={(e) => set({ about: e.target.value })}
              />
            </Field>
          </div>
          <Field label="Contact email">
            <Input
              type="email"
              value={form.contactEmail}
              onChange={(e) => set({ contactEmail: e.target.value })}
            />
          </Field>
          <Field label="Contact phone">
            <Input
              value={form.contactPhone}
              maxLength={40}
              onChange={(e) => set({ contactPhone: e.target.value })}
            />
          </Field>
          <Field label="Unpaid checkout holds stock for (minutes)" hint="10 to 120">
            <Input
              inputMode="numeric"
              value={form.checkoutHoldMinutes}
              onChange={(e) => set({ checkoutHoldMinutes: e.target.value })}
            />
          </Field>
          <Field label="Pay-at-pickup orders wait (days)" hint="1 to 14">
            <Input
              inputMode="numeric"
              value={form.pickupHoldDays}
              onChange={(e) => set({ pickupHoldDays: e.target.value })}
            />
          </Field>
          <div className="sm:col-span-2">
            <Checkbox
              label="Buyers may pay at pickup (pickup orders only; delivery is always paid online)"
              checked={form.payAtPickup}
              onChange={(e) => set({ payAtPickup: e.target.checked })}
            />
          </div>
          <div className="sm:col-span-2">
            <Field
              label="Delivery fee item"
              hint="A service item that carries delivery and shipping fees on the invoice. Needed before zones with a fee take orders."
            >
              {fee ? (
                <div className="flex items-center gap-2 text-sm">
                  <span>
                    {fee.name} <span className="font-mono text-xs text-ink-muted">{fee.sku}</span>
                  </span>
                  {canEdit && (
                    <Button type="button" variant="ghost" className="px-2 py-1" onClick={() => setFee(null)}>
                      Change
                    </Button>
                  )}
                </div>
              ) : canEdit ? (
                <VariantPicker
                  label="Choose a service item"
                  kinds={['service']}
                  onPick={(v) => setFee({ variantId: v.variantId, sku: v.sku, name: variantLabel(v) })}
                />
              ) : (
                <p className="text-sm text-ink-muted">Not set</p>
              )}
            </Field>
          </div>
        </fieldset>
        {message && <Alert kind={message.kind}>{message.text}</Alert>}
        {canEdit && (
          <Button type="submit" busy={save.isPending}>
            Save store
          </Button>
        )}
      </form>
    </Card>
  );
}

function PayMongoCard({ settings: s, canEdit }: { settings: StorefrontSettings; canEdit: boolean }) {
  const saved = useSaved();
  const g = s.gateway;
  const [publicKey, setPublicKey] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [methods, setMethods] = useState<OnlineMethod[]>(
    g.methods.length > 0 ? g.methods : ['gcash', 'card'],
  );
  const [message, setMessage] = useState<Message>(null);
  const done = (text: string) => (n: StorefrontSettings) => {
    saved(n);
    setSecretKey('');
    setPublicKey('');
    setMessage({ kind: 'success', text });
  };
  const fail = (e: unknown) => setMessage({ kind: 'error', text: errorMessage(e) });
  const connect = useMutation({
    mutationFn: () =>
      api<StorefrontSettings>('/storefront/gateway', {
        method: 'PUT',
        body: { publicKey: publicKey.trim(), secretKey: secretKey.trim(), methods },
      }),
    onSuccess: done('PayMongo is connected.'),
    onError: fail,
  });
  const update = useMutation({
    mutationFn: () => api<StorefrontSettings>('/storefront/gateway', { method: 'PATCH', body: { methods } }),
    onSuccess: done('Payment methods saved.'),
    onError: fail,
  });
  const disconnect = useMutation({
    mutationFn: () => api<StorefrontSettings>('/storefront/gateway', { method: 'DELETE' }),
    onSuccess: done('PayMongo is disconnected. Buyers can only pay at pickup now.'),
    onError: fail,
  });
  const toggle = (m: OnlineMethod, on: boolean) =>
    setMethods(on ? [...methods, m] : methods.filter((x) => x !== m));

  return (
    <Card
      title="Online payment (PayMongo)"
      description="Your own PayMongo account: payments go straight to it, and its fees and payouts stay between you and PayMongo. The secret key is stored encrypted and never shown again."
      actions={
        g.connected ? (
          <Badge tone="success">{g.live ? 'Connected, live' : 'Connected, test mode'}</Badge>
        ) : (
          <Badge>Not connected</Badge>
        )
      }
    >
      <div className="space-y-4">
        {g.connected && (
          <p className="text-sm">
            Public key <span className="font-mono">{g.publicKey}</span>.{' '}
            {g.webhook
              ? 'PayMongo tells ABOS about payments as they happen.'
              : 'Payment events are not set up (the API has no public address); payments are confirmed when the buyer returns to the store or before an order expires.'}
          </p>
        )}
        <fieldset disabled={!canEdit} className="space-y-3">
          <p className="text-sm font-medium">Methods on the checkout page</p>
          <div className="flex flex-wrap gap-4">
            {(Object.entries(ONLINE_METHODS) as [OnlineMethod, string][]).map(([k, v]) => (
              <Checkbox
                key={k}
                label={v}
                checked={methods.includes(k)}
                onChange={(e) => toggle(k, e.target.checked)}
              />
            ))}
          </div>
          <p className="text-xs text-ink-muted">
            Offer only methods that are turned on in your PayMongo account.
          </p>
          {!g.connected && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Public key" hint="pk_test_… or pk_live_…">
                <Input value={publicKey} autoComplete="off" onChange={(e) => setPublicKey(e.target.value)} />
              </Field>
              <Field label="Secret key" hint="sk_test_… or sk_live_…">
                <Input
                  type="password"
                  value={secretKey}
                  autoComplete="off"
                  onChange={(e) => setSecretKey(e.target.value)}
                />
              </Field>
            </div>
          )}
        </fieldset>
        {message && <Alert kind={message.kind}>{message.text}</Alert>}
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            {g.connected ? (
              <>
                <Button
                  busy={update.isPending}
                  disabled={methods.length === 0}
                  onClick={() => update.mutate()}
                >
                  Save methods
                </Button>
                <Button
                  variant="danger"
                  busy={disconnect.isPending}
                  onClick={() => {
                    if (confirm('Disconnect PayMongo? Buyers will not be able to pay online.'))
                      disconnect.mutate();
                  }}
                >
                  Disconnect
                </Button>
              </>
            ) : (
              <Button
                busy={connect.isPending}
                disabled={!publicKey.trim() || !secretKey.trim() || methods.length === 0}
                onClick={() => connect.mutate()}
              >
                Check and connect
              </Button>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

function BranchesCard({ canEdit }: { canEdit: boolean }) {
  const auth = useAuth();
  const tenantId = auth.tenant?.tenant.id;
  const branches = useQuery({
    queryKey: ['storefront', tenantId, 'branches'],
    queryFn: () => api<StorefrontBranch[]>('/storefront/branches'),
  });
  if (branches.isLoading) return <Loading />;
  if (branches.isError) return <Alert>{errorMessage(branches.error)}</Alert>;
  const configured = new Map((branches.data ?? []).map((b) => [b.branch.id, b]));
  return (
    <Card
      title="Branches"
      description="Which branches take online orders, and the stock location their orders come from. Buyers choose a branch first."
    >
      <div className="space-y-4">
        {(auth.tenant?.branches ?? []).map((b) => (
          <BranchRow key={b.id} branch={b} current={configured.get(b.id) ?? null} canEdit={canEdit} />
        ))}
      </div>
    </Card>
  );
}

function BranchRow({
  branch,
  current,
  canEdit,
}: {
  branch: { id: string; name: string };
  current: StorefrontBranch | null;
  canEdit: boolean;
}) {
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  const warehouses = useWarehouses();
  const [form, setForm] = useState(() => ({
    warehouseId: current?.warehouse.id ?? '',
    pickup: current?.pickup ?? true,
    delivery: current?.delivery ?? false,
    pickupNote: current?.pickupNote ?? '',
    active: current?.active ?? false,
  }));
  const [message, setMessage] = useState<Message>(null);
  const save = useMutation({
    mutationFn: () =>
      api<StorefrontBranch>(`/storefront/branches/${branch.id}`, {
        method: 'PUT',
        body: { ...form, pickupNote: form.pickupNote.trim() || null },
      }),
    onSuccess: () => {
      setMessage({ kind: 'success', text: 'Saved.' });
      void qc.invalidateQueries({ queryKey: ['storefront', tenantId, 'branches'] });
    },
    onError: (e) => setMessage({ kind: 'error', text: errorMessage(e) }),
  });
  const set = (patch: Partial<typeof form>) => setForm({ ...form, ...patch });
  return (
    <div className="rounded-md border border-line p-4">
      <div className="mb-3 flex items-center gap-2">
        <p className="font-medium">{branch.name}</p>
        {current?.active ? <Badge tone="success">Selling online</Badge> : <Badge>Not online</Badge>}
      </div>
      <fieldset disabled={!canEdit} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Stock from">
          <Select value={form.warehouseId} onChange={(e) => set({ warehouseId: e.target.value })}>
            <option value="">Choose a location</option>
            {(warehouses.data?.items ?? []).map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </Select>
        </Field>
        <div className="flex flex-col justify-end gap-1.5">
          <Checkbox
            label="Pickup"
            checked={form.pickup}
            onChange={(e) => set({ pickup: e.target.checked })}
          />
          <Checkbox
            label="Delivery and shipping"
            checked={form.delivery}
            onChange={(e) => set({ delivery: e.target.checked })}
          />
        </div>
        <Field label="Pickup note">
          <Input
            value={form.pickupNote}
            maxLength={300}
            placeholder="Opening hours, where to come"
            onChange={(e) => set({ pickupNote: e.target.value })}
          />
        </Field>
        <div className="flex flex-col justify-end">
          <Checkbox
            label="Take online orders"
            checked={form.active}
            onChange={(e) => set({ active: e.target.checked })}
          />
        </div>
      </fieldset>
      {message && (
        <div className="mt-3">
          <Alert kind={message.kind}>{message.text}</Alert>
        </div>
      )}
      {canEdit && (
        <Button
          className="mt-3"
          variant="secondary"
          busy={save.isPending}
          disabled={!form.warehouseId}
          onClick={() => {
            setMessage(null);
            save.mutate();
          }}
        >
          Save branch
        </Button>
      )}
    </div>
  );
}

function ZonesCard({ canEdit, currency }: { canEdit: boolean; currency: string }) {
  const auth = useAuth();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const zones = useQuery({
    queryKey: ['storefront', tenantId, 'zones'],
    queryFn: () => api<DeliveryZone[]>('/storefront/zones'),
  });
  const blank = {
    branchId: auth.tenant?.branches[0]?.id ?? '',
    name: '',
    method: 'delivery' as 'delivery' | 'courier',
    postalCodes: '',
    fee: '',
    freeOver: '',
    minOrder: '',
    livestockAllowed: false,
    etaNote: '',
  };
  const [form, setForm] = useState(blank);
  const [adding, setAdding] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['storefront', tenantId, 'zones'] });
  const codes = (t: string) =>
    t
      .split(/[\s,]+/)
      .map((c) => c.trim())
      .filter(Boolean);
  const create = useMutation({
    mutationFn: () => {
      const fee = parseMoney(form.fee);
      if (fee === null) throw new Error('Enter the fee (0 for free).');
      return api<DeliveryZone>('/storefront/zones', {
        method: 'POST',
        body: {
          branchId: form.branchId,
          name: form.name.trim(),
          method: form.method,
          postalCodes: codes(form.postalCodes),
          fee,
          freeOver: form.freeOver.trim() ? parseMoney(form.freeOver) : null,
          minOrder: form.minOrder.trim() ? parseMoney(form.minOrder) : null,
          livestockAllowed: form.method === 'delivery' && form.livestockAllowed,
          etaNote: form.etaNote.trim() || null,
        },
      });
    },
    onSuccess: () => {
      setForm(blank);
      setAdding(false);
      setMessage({ kind: 'success', text: 'Zone added.' });
      refresh();
    },
    onError: (e) =>
      setMessage({
        kind: 'error',
        text: e instanceof ApiError ? e.message : e instanceof Error ? e.message : errorMessage(e),
      }),
  });
  const archive = useMutation({
    mutationFn: (z: DeliveryZone) =>
      api<DeliveryZone>(`/storefront/zones/${z.id}`, {
        method: 'PATCH',
        body: { status: z.status === 'active' ? 'archived' : 'active' },
      }),
    onSuccess: refresh,
    onError: (e) => setMessage({ kind: 'error', text: errorMessage(e) }),
  });
  const set = (patch: Partial<typeof form>) => setForm({ ...form, ...patch });
  const money = (v: number | null) => (v === null ? '—' : formatMoney(v, currency));

  return (
    <Card
      title="Delivery zones"
      description="Where each branch delivers, by postal code. Live animals go only by your own delivery, never by courier, and only to zones that allow them."
      actions={
        canEdit && !adding ? (
          <Button variant="secondary" onClick={() => setAdding(true)}>
            Add zone
          </Button>
        ) : undefined
      }
    >
      <div className="space-y-4">
        {adding && (
          <form
            className="rounded-md border border-line p-4"
            onSubmit={(e) => {
              e.preventDefault();
              setMessage(null);
              create.mutate();
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Branch">
                <Select value={form.branchId} onChange={(e) => set({ branchId: e.target.value })}>
                  {(auth.tenant?.branches ?? []).map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Zone name">
                <Input value={form.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} />
              </Field>
              <Field label="How">
                <Select
                  value={form.method}
                  onChange={(e) => set({ method: e.target.value as 'delivery' | 'courier' })}
                >
                  <option value="delivery">Our own delivery</option>
                  <option value="courier">Courier (dry goods only)</option>
                </Select>
              </Field>
              <div className="sm:col-span-2 lg:col-span-3">
                <Field
                  label="Postal codes"
                  hint="Codes or ranges separated by commas, for example 1600-1612, 1800. Leave empty to cover everywhere (courier)."
                >
                  <Input value={form.postalCodes} onChange={(e) => set({ postalCodes: e.target.value })} />
                </Field>
              </div>
              <Field label="Fee">
                <Input inputMode="decimal" value={form.fee} onChange={(e) => set({ fee: e.target.value })} />
              </Field>
              <Field label="Free from (optional)">
                <Input
                  inputMode="decimal"
                  value={form.freeOver}
                  onChange={(e) => set({ freeOver: e.target.value })}
                />
              </Field>
              <Field label="Minimum order (optional)">
                <Input
                  inputMode="decimal"
                  value={form.minOrder}
                  onChange={(e) => set({ minOrder: e.target.value })}
                />
              </Field>
              <Field label="When it arrives (shown to buyers)">
                <Input
                  value={form.etaNote}
                  maxLength={160}
                  placeholder="Same day if ordered before 2 pm"
                  onChange={(e) => set({ etaNote: e.target.value })}
                />
              </Field>
              {form.method === 'delivery' && (
                <div className="flex items-end">
                  <Checkbox
                    label="Live animals may be delivered here"
                    checked={form.livestockAllowed}
                    onChange={(e) => set({ livestockAllowed: e.target.checked })}
                  />
                </div>
              )}
            </div>
            <div className="mt-3 flex gap-2">
              <Button type="submit" busy={create.isPending}>
                Add zone
              </Button>
              <Button type="button" variant="ghost" onClick={() => setAdding(false)}>
                Cancel
              </Button>
            </div>
          </form>
        )}
        {message && <Alert kind={message.kind}>{message.text}</Alert>}
        {zones.isError ? (
          <Alert>{errorMessage(zones.error)}</Alert>
        ) : zones.isLoading ? (
          <Loading />
        ) : (zones.data ?? []).length === 0 ? (
          <EmptyState title="No delivery zones">Without zones, buyers can only pick up.</EmptyState>
        ) : (
          <Table head={['Zone', 'Branch', 'How', 'Postal codes', 'Fee', 'Free from', 'Live animals', '']}>
            {(zones.data ?? []).map((z) => (
              <tr key={z.id} className={z.status === 'archived' ? 'text-ink-faint' : undefined}>
                <Td>
                  {z.name}
                  {z.etaNote && <span className="block text-xs text-ink-muted">{z.etaNote}</span>}
                </Td>
                <Td>{z.branch.name}</Td>
                <Td>{z.method === 'courier' ? 'Courier' : 'Own delivery'}</Td>
                <Td className="font-mono text-xs">
                  {z.postalCodes.length > 0 ? z.postalCodes.join(', ') : 'Everywhere'}
                </Td>
                <Td className="tabular-nums">{money(z.fee)}</Td>
                <Td className="tabular-nums">{money(z.freeOver)}</Td>
                <Td>
                  {z.livestockAllowed ? 'Yes' : 'No'}
                  {z.blockedListings.length > 0 && (
                    <span className="block text-xs text-ink-muted">
                      Not: {z.blockedListings.map((l) => l.name).join(', ')}
                    </span>
                  )}
                </Td>
                <Td>
                  {canEdit && (
                    <Button
                      variant="ghost"
                      className="px-2 py-1"
                      busy={archive.isPending && archive.variables?.id === z.id}
                      onClick={() => archive.mutate(z)}
                    >
                      {z.status === 'active' ? 'Archive' : 'Restore'}
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </div>
    </Card>
  );
}

function ItemsCard({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  const [kind, setKind] = useState('');
  const [published, setPublished] = useState('');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const list = usePagedList<StorefrontItem>('storefront-items', '/storefront/items', { kind, published, q });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const keyOf = (i: StorefrontItem) => `${i.kind}:${i.id}`;
  // A new filter shows other items: start the selection again.
  useEffect(() => setSelected(new Set()), [kind, published, q]);
  const bulk = useMutation({
    mutationFn: (v: { published: boolean; scope: 'selected' | 'matching' }) =>
      api<BulkPublishResult>('/storefront/items/bulk', {
        method: 'POST',
        body:
          v.scope === 'selected'
            ? {
                published: v.published,
                items: list.items
                  .filter((i) => selected.has(keyOf(i)))
                  .map((i) => ({ kind: i.kind, id: i.id })),
              }
            : { published: v.published, filter: { kind: kind || undefined, q: q || undefined } },
      }),
    onSuccess: (r, v) => {
      setError(null);
      setSelected(new Set());
      setNotice(bulkSummary(r, v.published));
      void qc.invalidateQueries({ queryKey: ['storefront-items', tenantId] });
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const selectable = list.items.filter((i) => i.active || i.published);
  const allSelected = selectable.length > 0 && selectable.every((i) => selected.has(keyOf(i)));
  const toggle = (k: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(k);
    else next.delete(k);
    setSelected(next);
  };
  const matching = kind === 'product' ? 'products' : kind === 'livestock' ? 'livestock listings' : 'items';
  const scopeText = q ? `all ${matching} matching "${q}"` : `all ${matching}`;
  const publish = useMutation({
    mutationFn: (v: { item: StorefrontItem; patch: Partial<StorefrontItem> }) => {
      const next = { ...v.item, ...v.patch };
      return api<StorefrontItem>(`/storefront/items/${v.item.kind}/${v.item.id}`, {
        method: 'PUT',
        body: {
          published: next.published,
          featured: next.featured,
          onlineNote: next.onlineNote,
          livestockMode: next.livestockMode ?? 'pickup_only',
        },
      });
    },
    onSuccess: () => {
      setError(null);
      void qc.invalidateQueries({ queryKey: ['storefront-items', tenantId] });
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Card
      title="What is sold online"
      description="Publish products and livestock listings. Livestock is offered only from saleable batches (never in quarantine, on hold or sick), and by default for pickup only."
    >
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Field label="Kind">
          <Select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">Products and livestock</option>
            <option value="product">Products</option>
            <option value="livestock">Livestock</option>
          </Select>
        </Field>
        <Field label="Online">
          <Select value={published} onChange={(e) => setPublished(e.target.value)}>
            <option value="">All</option>
            <option value="true">Published</option>
            <option value="false">Not published</option>
          </Select>
        </Field>
        <Field label="Search">
          <Input
            type="search"
            placeholder="Name or code"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
      </div>
      {error && (
        <div className="mb-3">
          <Alert>{error}</Alert>
        </div>
      )}
      {notice && (
        <div className="mb-3">
          <Alert kind="success">{notice}</Alert>
        </div>
      )}
      {canEdit && list.items.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-line bg-canvas p-3 text-sm">
          {selected.size > 0 ? (
            <>
              <span className="font-medium">{selected.size} selected</span>
              <Button
                variant="secondary"
                className="px-2 py-1"
                busy={bulk.isPending && bulk.variables?.scope === 'selected' && bulk.variables.published}
                disabled={bulk.isPending || selected.size > BULK_PUBLISH_MAX_ITEMS}
                onClick={() => bulk.mutate({ published: true, scope: 'selected' })}
              >
                Publish selected
              </Button>
              <Button
                variant="ghost"
                className="px-2 py-1"
                busy={bulk.isPending && bulk.variables?.scope === 'selected' && !bulk.variables.published}
                disabled={bulk.isPending || selected.size > BULK_PUBLISH_MAX_ITEMS}
                onClick={() => bulk.mutate({ published: false, scope: 'selected' })}
              >
                Hide selected
              </Button>
              <Button variant="ghost" className="px-2 py-1" onClick={() => setSelected(new Set())}>
                Clear selection
              </Button>
            </>
          ) : (
            <>
              <span className="text-ink-muted">Tick items to publish or hide them together, or:</span>
              <Button
                variant="secondary"
                className="px-2 py-1"
                busy={bulk.isPending && bulk.variables?.scope === 'matching' && bulk.variables.published}
                disabled={bulk.isPending}
                onClick={() => {
                  if (
                    window.confirm(
                      `Publish ${scopeText}? Archived items and individually tracked livestock are skipped.`,
                    )
                  )
                    bulk.mutate({ published: true, scope: 'matching' });
                }}
              >
                Publish {scopeText}
              </Button>
              <Button
                variant="ghost"
                className="px-2 py-1"
                busy={bulk.isPending && bulk.variables?.scope === 'matching' && !bulk.variables.published}
                disabled={bulk.isPending}
                onClick={() => {
                  if (window.confirm(`Hide ${scopeText} from the online store?`))
                    bulk.mutate({ published: false, scope: 'matching' });
                }}
              >
                Hide {scopeText}
              </Button>
            </>
          )}
        </div>
      )}
      {list.isError ? (
        <Alert>{errorMessage(list.error)}</Alert>
      ) : list.isLoading ? (
        <Loading />
      ) : list.items.length === 0 ? (
        <EmptyState title="Nothing found" />
      ) : (
        <>
          <Table
            head={[
              ...(canEdit
                ? [
                    <input
                      key="all"
                      type="checkbox"
                      aria-label="Select all shown"
                      className="size-4 accent-primary"
                      checked={allSelected}
                      disabled={selectable.length === 0}
                      onChange={(e) =>
                        setSelected(e.target.checked ? new Set(selectable.map(keyOf)) : new Set())
                      }
                    />,
                  ]
                : []),
              'Item',
              'Kind',
              'Category',
              'Online',
              'Featured',
              'Livestock by',
              '',
            ]}
          >
            {list.items.map((i) => {
              const busy = publish.isPending && publish.variables?.item.id === i.id;
              return (
                <tr key={keyOf(i)} className={i.active ? undefined : 'text-ink-faint'}>
                  {canEdit && (
                    <Td>
                      <input
                        type="checkbox"
                        aria-label={`Select ${i.name}`}
                        className="size-4 accent-primary"
                        checked={selected.has(keyOf(i))}
                        disabled={!i.active && !i.published}
                        onChange={(e) => toggle(keyOf(i), e.target.checked)}
                      />
                    </Td>
                  )}
                  <Td>
                    {i.name}
                    <span className="block font-mono text-xs text-ink-muted">{i.code}</span>
                  </Td>
                  <Td>{i.kind === 'product' ? 'Product' : 'Livestock'}</Td>
                  <Td>{i.category ?? '—'}</Td>
                  <Td>{i.published ? <Badge tone="success">Published</Badge> : <Badge>Hidden</Badge>}</Td>
                  <Td>
                    <Checkbox
                      label="Featured"
                      checked={i.featured}
                      disabled={!canEdit || !i.published || busy}
                      onChange={(e) => publish.mutate({ item: i, patch: { featured: e.target.checked } })}
                    />
                  </Td>
                  <Td>
                    {i.kind === 'livestock' ? (
                      <Select
                        aria-label={`How ${i.name} is handed over`}
                        value={i.livestockMode ?? 'pickup_only'}
                        disabled={!canEdit || busy}
                        onChange={(e) =>
                          publish.mutate({
                            item: i,
                            patch: { livestockMode: e.target.value as 'pickup_only' | 'pickup_and_delivery' },
                          })
                        }
                        className="py-1"
                      >
                        <option value="pickup_only">Pickup only</option>
                        <option value="pickup_and_delivery">Pickup or own delivery</option>
                      </Select>
                    ) : (
                      '—'
                    )}
                  </Td>
                  <Td>
                    {canEdit && (
                      <Button
                        variant={i.published ? 'ghost' : 'secondary'}
                        className="px-2 py-1"
                        busy={busy}
                        disabled={!i.active && !i.published}
                        onClick={() => publish.mutate({ item: i, patch: { published: !i.published } })}
                      >
                        {i.published ? 'Hide' : 'Publish'}
                      </Button>
                    )}
                  </Td>
                </tr>
              );
            })}
          </Table>
          <MoreButton
            hasMore={!!list.hasNextPage}
            busy={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
          />
        </>
      )}
    </Card>
  );
}

/** What a bulk publish did, in one sentence. */
function bulkSummary(r: BulkPublishResult, published: boolean): string {
  const verb = published ? 'Published' : 'Hid';
  const parts = [`${verb} ${r.changed} item${r.changed === 1 ? '' : 's'}.`];
  if (r.unchanged > 0) parts.push(`${r.unchanged} already ${published ? 'published' : 'hidden'}.`);
  if (r.skipped.individuallyTracked > 0)
    parts.push(
      `${r.skipped.individuallyTracked} individually tracked livestock listing${r.skipped.individuallyTracked === 1 ? '' : 's'} skipped (sold in the shop only).`,
    );
  if (r.skipped.inactive > 0) parts.push(`${r.skipped.inactive} archived skipped.`);
  if (r.skipped.notFound > 0) parts.push(`${r.skipped.notFound} no longer found.`);
  return parts.join(' ');
}
