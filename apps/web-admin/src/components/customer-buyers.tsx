'use client';

import type { Customer, WholesaleBuyer } from '@abos/contracts';
import { WHOLESALE_BUYER_STATUSES } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { StatusBadge } from './status-badge';
import { Alert, Button, Card, EmptyState, Field, Input, Loading, Table, Td } from './ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime } from '@/lib/format';

/**
 * People who order online for a wholesale customer (Milestone 11c, ADR-040). The shop invites them by
 * email; they accept on the storefront with an account under that email, then see the customer's
 * price-list prices and may order on its account within its credit. Removing a person ends that.
 */
export function BuyersSection({ customer: c }: { customer: Customer }) {
  const auth = useAuth();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const manage = auth.can('wholesale_buyers.manage') && auth.has('ecommerce');
  const key = ['wholesale-buyers', tenantId, c.id];
  const buyers = useQuery({
    queryKey: key,
    queryFn: () =>
      api<{ items: WholesaleBuyer[] }>('/wholesale-buyers', { query: { customerId: c.id, limit: 100 } }),
  });
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const done = (message: string) => {
    setError(null);
    setNotice(message);
    void qc.invalidateQueries({ queryKey: key });
  };
  const fail = (e: unknown) => {
    setNotice(null);
    setError(errorMessage(e));
  };
  const invite = useMutation({
    mutationFn: () =>
      api<WholesaleBuyer>('/wholesale-buyers', {
        method: 'POST',
        body: { customerId: c.id, email: email.trim() },
      }),
    onSuccess: (b) => {
      setEmail('');
      done(`Invitation sent to ${b.email}.`);
    },
    onError: fail,
  });
  const resend = useMutation({
    mutationFn: (id: string) => api<WholesaleBuyer>(`/wholesale-buyers/${id}/resend`, { method: 'POST' }),
    onSuccess: (b) => done(`Invitation sent again to ${b.email}.`),
    onError: fail,
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api<WholesaleBuyer>(`/wholesale-buyers/${id}/revoke`, { method: 'POST' }),
    onSuccess: (b) => done(`${b.email} can no longer order for ${c.name}.`),
    onError: fail,
  });

  const items = buyers.data?.items ?? [];
  return (
    <Card
      title="Online buyers"
      description={`People who may order on the online store for ${c.name}, at its prices${
        c.credit.creditLimit !== null ? ' and on its account' : ''
      }. Each signs in with the email address invited.`}
    >
      {!auth.has('ecommerce') && (
        <div className="mb-4">
          <Alert kind="info">Online ordering needs the online store in your plan.</Alert>
        </div>
      )}
      {c.classification !== 'wholesale' && (
        <div className="mb-4">
          <Alert kind="info">
            Only wholesale customers can have online buyers. Change the classification in Profile.
          </Alert>
        </div>
      )}
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      {notice && (
        <div className="mb-4">
          <Alert kind="success">{notice}</Alert>
        </div>
      )}
      {buyers.isLoading ? (
        <Loading />
      ) : buyers.isError ? (
        <Alert>{errorMessage(buyers.error)}</Alert>
      ) : items.length === 0 ? (
        <EmptyState title="No online buyers">
          Invite someone below to let them order for this customer.
        </EmptyState>
      ) : (
        <Table head={['Email', 'Person', 'Status', 'Invited', '']}>
          {items.map((b) => (
            <tr key={b.id}>
              <Td>{b.email}</Td>
              <Td>{b.user?.name ?? '—'}</Td>
              <Td>
                <StatusBadge status={b.status} label={WHOLESALE_BUYER_STATUSES[b.status]} />
                {b.status === 'invited' && b.expiresAt && (
                  <span className="block text-xs text-ink-muted">until {formatDate(b.expiresAt)}</span>
                )}
              </Td>
              <Td className="whitespace-nowrap">
                {formatDateTime(b.invitedAt)}
                {b.invitedBy && <span className="block text-xs text-ink-muted">by {b.invitedBy}</span>}
              </Td>
              <Td>
                {manage && (
                  <span className="flex flex-wrap justify-end gap-2">
                    {(b.status === 'invited' || b.status === 'expired') && (
                      <Button
                        variant="secondary"
                        busy={resend.isPending && resend.variables === b.id}
                        disabled={resend.isPending}
                        onClick={() => resend.mutate(b.id)}
                      >
                        Send again
                      </Button>
                    )}
                    {(b.status === 'invited' || b.status === 'active' || b.status === 'expired') && (
                      <Button
                        variant="danger"
                        busy={revoke.isPending && revoke.variables === b.id}
                        disabled={revoke.isPending}
                        onClick={() => {
                          if (confirm(`Stop ${b.email} ordering for ${c.name}?`)) revoke.mutate(b.id);
                        }}
                      >
                        Remove
                      </Button>
                    )}
                  </span>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      )}
      {manage && c.classification === 'wholesale' && (
        <form
          className="mt-4 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (email.trim()) invite.mutate();
          }}
        >
          <div className="min-w-64 flex-1">
            <Field label="Invite by email">
              <Input
                type="email"
                required
                maxLength={254}
                placeholder="buyer@business.example"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </Field>
          </div>
          <Button type="submit" busy={invite.isPending} disabled={!email.trim()}>
            Send invitation
          </Button>
        </form>
      )}
    </Card>
  );
}
