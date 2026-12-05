'use client';

import type { LoyaltySettings } from '@abos/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { FormShell } from '@/components/customer-form';
import { Alert, Button, Card, Checkbox, Field, Input, Loading, PageHeader } from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useLoyaltySettings, wholeNumber } from '@/lib/crm';
import { formatMoney, moneyInput, parseMoney } from '@/lib/format';

interface Form {
  enabled: boolean;
  earnAmount: string;
  pointValue: string;
  expiryMonths: string;
  minRedeemPoints: string;
}

function toForm(s: LoyaltySettings): Form {
  return {
    enabled: s.enabled,
    earnAmount: moneyInput(s.earnAmount),
    pointValue: moneyInput(s.pointValue),
    expiryMonths: s.expiryMonths === null ? '' : String(s.expiryMonths),
    minRedeemPoints: String(s.minRedeemPoints),
  };
}

export default function LoyaltySettingsPage() {
  const auth = useAuth();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const currency = auth.tenant?.tenant.baseCurrency ?? 'PHP';
  const enabled = auth.has('crm');
  const settings = useLoyaltySettings(enabled);
  const canEdit = auth.can('loyalty.manage');
  const [form, setForm] = useState<Form | null>(null);
  const [message, setMessage] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  useEffect(() => {
    if (settings.data) setForm(toForm(settings.data));
  }, [settings.data]);

  const save = useMutation({
    mutationFn: () => {
      if (!form) throw new Error('Settings are still loading.');
      const earnAmount = parseMoney(form.earnAmount);
      if (earnAmount === null || earnAmount <= 0)
        throw new Error('Amount spent for one point: enter an amount above zero, such as 100.');
      const pointValue = parseMoney(form.pointValue);
      if (pointValue === null || pointValue <= 0)
        throw new Error('Value of one point: enter an amount above zero, such as 1.00.');
      const expiryMonths = form.expiryMonths.trim()
        ? wholeNumber(form.expiryMonths, 'Points expire after (months)', 1, 120)
        : null;
      return api<LoyaltySettings>('/loyalty/settings', {
        method: 'PUT',
        body: {
          enabled: form.enabled,
          earnAmount,
          pointValue,
          expiryMonths,
          minRedeemPoints: wholeNumber(form.minRedeemPoints, 'Fewest points to redeem', 0, 1_000_000),
        },
      });
    },
    onSuccess: (s) => {
      qc.setQueryData(['loyalty-settings', tenantId], s);
      setMessage({ kind: 'success', text: 'Loyalty settings saved.' });
    },
    onError: (e) => setMessage({ kind: 'error', text: failureMessage(e) }),
  });

  if (!enabled) {
    return (
      <>
        <PageHeader title="Loyalty" />
        <Alert kind="info">Customers and loyalty are not part of this business&apos;s plan.</Alert>
      </>
    );
  }
  const earn = form ? parseMoney(form.earnAmount) : null;
  const value = form ? parseMoney(form.pointValue) : null;

  return (
    <>
      <PageHeader
        title="Loyalty"
        description="Customers on a sale earn points on what they spend and can pay with them later."
      />
      <Card>
        {settings.isError ? (
          <Alert>{errorMessage(settings.error)}</Alert>
        ) : !form ? (
          <Loading />
        ) : (
          <FormShell
            onSubmit={() => {
              setMessage(null);
              save.mutate();
            }}
          >
            <fieldset disabled={!canEdit} className="space-y-4">
              <Checkbox
                label="Loyalty points are on"
                description="Off: no points are earned or redeemed at the till. Points already earned are kept."
                checked={form.enabled}
                onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  label="Amount spent for one point"
                  hint={earn ? `One point for every ${formatMoney(earn, currency)} spent` : 'e.g. 100.00'}
                >
                  <Input
                    inputMode="decimal"
                    value={form.earnAmount}
                    onChange={(e) => setForm({ ...form, earnAmount: e.target.value })}
                  />
                </Field>
                <Field
                  label="Value of one point"
                  hint={value ? `100 points pay ${formatMoney(value * 100, currency)}` : 'e.g. 1.00'}
                >
                  <Input
                    inputMode="decimal"
                    value={form.pointValue}
                    onChange={(e) => setForm({ ...form, pointValue: e.target.value })}
                  />
                </Field>
                <Field label="Points expire after (months)" hint="Leave empty: points never expire">
                  <Input
                    type="number"
                    min={1}
                    max={120}
                    value={form.expiryMonths}
                    onChange={(e) => setForm({ ...form, expiryMonths: e.target.value })}
                  />
                </Field>
                <Field label="Fewest points to redeem at once" hint="0: any number of points">
                  <Input
                    type="number"
                    min={0}
                    value={form.minRedeemPoints}
                    onChange={(e) => setForm({ ...form, minRedeemPoints: e.target.value })}
                  />
                </Field>
              </div>
            </fieldset>
            {message && <Alert kind={message.kind}>{message.text}</Alert>}
            {canEdit ? (
              <Button type="submit" busy={save.isPending}>
                Save loyalty settings
              </Button>
            ) : (
              <p className="text-sm text-ink-muted">Changing these needs loyalty.manage.</p>
            )}
          </FormShell>
        )}
      </Card>
    </>
  );
}
