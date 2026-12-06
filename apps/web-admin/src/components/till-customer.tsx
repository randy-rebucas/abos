'use client';

import { isMemberCode, type PosCustomer, type Quote } from '@abos/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CloudOff, Search, UserPlus, UserRound, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { MARKETING_CONSENT } from './customer-form';
import { Alert, Badge, Button, Checkbox, Field, Input } from './ui';
import { api, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { CLASSIFICATION_LABELS, formatPoints } from '@/lib/crm';
import { formatMoney } from '@/lib/format';

/**
 * The customer on a sale at the till: search by name, phone, email or code, or add one quickly.
 * A scanned customer-app member card (Milestone 10b) attaches its customer on Enter.
 * Online only; offline the till sells without a customer record (ADR-023, Milestone 5a).
 */
export function TillCustomer({
  customer,
  onChange,
  offline,
  loyalty,
  currency,
}: {
  customer: PosCustomer | null;
  onChange: (c: PosCustomer | null) => void;
  offline: boolean;
  loyalty: Quote['loyalty'];
  currency: string;
}) {
  const tenantId = useAuth().tenant?.tenant.id;
  const money = (v: number) => formatMoney(v, currency);
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [quick, setQuick] = useState({ name: '', phone: '', email: '', marketingOptIn: false });
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const results = useQuery({
    queryKey: ['pos-customers', tenantId, q],
    queryFn: () => api<{ items: PosCustomer[] }>('/pos/customers', { query: { q, limit: 8 } }),
    enabled: q.length > 0 && !offline && customer === null,
    staleTime: 10_000,
  });
  const create = useMutation({
    mutationFn: () => {
      if (!quick.name.trim()) throw new Error('Enter the customer’s name.');
      return api<PosCustomer>('/pos/customers', {
        method: 'POST',
        body: {
          name: quick.name.trim(),
          phone: quick.phone.trim() || null,
          email: quick.email.trim() || null,
          marketingOptIn: quick.marketingOptIn,
        },
      });
    },
    onSuccess: (c) => {
      setAdding(false);
      setQuick({ name: '', phone: '', email: '', marketingOptIn: false });
      setText('');
      setError(null);
      onChange(c);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  if (customer) {
    return (
      <div className="flex flex-wrap items-start gap-3 rounded-lg border border-brand-200 bg-brand-50 p-4">
        <UserRound className="mt-0.5 size-5 text-brand-700" aria-hidden />
        <div className="min-w-0 flex-1 text-sm">
          <p className="font-medium">
            {customer.name} <span className="font-mono text-xs text-ink-muted">{customer.code}</span>{' '}
            <Badge>{CLASSIFICATION_LABELS[customer.classification]}</Badge>
            {customer.priceListName && (
              <>
                {' '}
                <Badge tone="brand">{customer.priceListName}</Badge>
              </>
            )}
          </p>
          <p className="text-ink-muted">
            {[customer.phone, customer.email].filter(Boolean).join(' · ') || 'No contact details'}
          </p>
          <p className="mt-1 flex flex-wrap gap-x-4">
            <span>
              Points <span className="font-medium tabular-nums">{formatPoints(customer.points)}</span>
              {loyalty && customer.points > 0 && (
                <span className="text-ink-muted"> (worth {money(customer.points * loyalty.pointValue)})</span>
              )}
            </span>
            {customer.creditAvailable !== null && (
              <span>
                Credit available{' '}
                <span className="font-medium tabular-nums">{money(customer.creditAvailable)}</span>
              </span>
            )}
          </p>
          {offline && (
            <p className="mt-1 flex items-center gap-1.5 text-warn">
              <CloudOff className="size-4" aria-hidden /> Offline: remove the customer to finish this sale
              now, or wait for the connection.
            </p>
          )}
        </div>
        <Button variant="ghost" className="px-2 py-1" onClick={() => onChange(null)}>
          <X className="size-4" aria-hidden /> Remove
        </Button>
      </div>
    );
  }

  if (offline) {
    return (
      <p className="flex items-center gap-2 rounded-lg border border-line bg-surface px-4 py-3 text-sm text-ink-muted">
        <CloudOff className="size-4" aria-hidden /> Customers, loyalty points and accounts need a connection.
      </p>
    );
  }

  const items = results.data?.items ?? [];
  return (
    <div className="space-y-3 rounded-lg border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-60 flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-ink-faint"
            aria-hidden
          />
          <Input
            type="search"
            aria-label="Find a customer"
            placeholder="Customer: name, phone, code or member card"
            className="pl-8"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                const term = text.trim();
                // A scanner types the member code and Enter faster than the search runs: look it up now.
                if (isMemberCode(term)) {
                  api<{ items: PosCustomer[] }>('/pos/customers', { query: { q: term, limit: 2 } }).then(
                    (r) => {
                      if (r.items.length === 1 && r.items[0]) {
                        setText('');
                        onChange(r.items[0]);
                      } else setError('No customer has this member card. Ask the customer to check the app.');
                    },
                    (err) => setError(failureMessage(err)),
                  );
                  return;
                }
                if (items.length === 1 && items[0]) onChange(items[0]);
              }
            }}
          />
        </div>
        <Button
          variant="secondary"
          onClick={() => {
            setAdding(!adding);
            setError(null);
            if (!adding && text.trim() && !/^[+\d\s()-]+$/.test(text.trim()))
              setQuick({ ...quick, name: text.trim() });
          }}
          aria-pressed={adding}
        >
          <UserPlus className="size-4" aria-hidden /> New customer
        </Button>
      </div>
      {error && !adding && <Alert>{error}</Alert>}
      {q && !adding && (
        <div className="rounded-md border border-line">
          {results.isError ? (
            <p className="px-3 py-2 text-sm text-danger">{failureMessage(results.error)}</p>
          ) : results.isLoading ? (
            <p className="px-3 py-2 text-sm text-ink-muted">Searching…</p>
          ) : items.length === 0 ? (
            <p className="px-3 py-2 text-sm text-ink-muted">No customers match “{q}”.</p>
          ) : (
            <ul className="divide-y divide-line">
              {items.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setText('');
                      onChange(c);
                    }}
                    className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-canvas"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{c.name}</span>
                      <span className="text-xs text-ink-muted">
                        {[c.code, c.phone, c.email].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <span className="text-right text-xs text-ink-muted">
                      {formatPoints(c.points)} pts
                      {c.creditAvailable !== null && (
                        <span className="block">credit {money(c.creditAvailable)}</span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {adding && (
        <form
          className="space-y-3 border-t border-line pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            create.mutate();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Name">
              <Input
                value={quick.name}
                onChange={(e) => setQuick({ ...quick, name: e.target.value })}
                maxLength={200}
                autoFocus
              />
            </Field>
            <Field label="Phone">
              <Input
                type="tel"
                value={quick.phone}
                onChange={(e) => setQuick({ ...quick, phone: e.target.value })}
                maxLength={20}
              />
            </Field>
            <Field label="Email">
              <Input
                type="email"
                value={quick.email}
                onChange={(e) => setQuick({ ...quick, email: e.target.value })}
                maxLength={254}
              />
            </Field>
          </div>
          <Checkbox
            label={MARKETING_CONSENT.label}
            description={MARKETING_CONSENT.description}
            checked={quick.marketingOptIn}
            onChange={(e) => setQuick({ ...quick, marketingOptIn: e.target.checked })}
          />
          {error && <Alert>{error}</Alert>}
          <div className="flex gap-2">
            <Button type="submit" busy={create.isPending}>
              Add and attach
            </Button>
            <Button type="button" variant="ghost" onClick={() => setAdding(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
