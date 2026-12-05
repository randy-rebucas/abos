'use client';

import {
  MORTALITY_POLICIES,
  type LivestockSettings,
  type MortalityPolicy,
  type SpeciesGroup,
} from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { FormShell } from '@/components/customer-form';
import { Alert, Button, Card, Checkbox, Field, Input, Loading, PageHeader, Table, Td } from '@/components/ui';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { parseHeads, useLivestockAccess } from '@/lib/livestock';

interface GroupDraft {
  group: SpeciesGroup;
  label: string;
  days: string;
  waived: boolean;
}

export default function LivestockSettingsPage() {
  const auth = useAuth();
  const access = useLivestockAccess();
  const tenantId = auth.tenant?.tenant.id;
  const qc = useQueryClient();
  const settings = useQuery({
    queryKey: ['livestock-settings', tenantId],
    queryFn: () => api<LivestockSettings>('/livestock/settings'),
  });
  const [policy, setPolicy] = useState<MortalityPolicy>('expense');
  const [defaultDays, setDefaultDays] = useState('');
  const [groups, setGroups] = useState<GroupDraft[]>([]);
  const [bredQuarantine, setBredQuarantine] = useState(false);
  const breeding = auth.has('breeding');
  const [error, setError] = useState<{ part: 'policy' | 'quarantine'; message: string } | null>(null);
  const [notice, setNotice] = useState<{ part: 'policy' | 'quarantine'; message: string } | null>(null);

  const load = (s: LivestockSettings) => {
    setPolicy(s.mortalityPolicy);
    setDefaultDays(String(s.defaultQuarantineDays));
    setBredQuarantine(s.bredQuarantine);
    setGroups(
      s.groups.map((g) => ({
        group: g.group,
        label: g.label,
        days: g.quarantineDays === null ? '' : String(g.quarantineDays),
        waived: g.waived,
      })),
    );
  };
  useEffect(() => {
    if (settings.data) load(settings.data);
  }, [settings.data]);

  const save = useMutation({
    mutationFn: ({ body }: { part: 'policy' | 'quarantine'; body: Record<string, unknown> }) =>
      api<LivestockSettings>('/livestock/settings', { method: 'PATCH', body }),
    onSuccess: (s, v) => {
      setError(null);
      setNotice({
        part: v.part,
        message: v.part === 'policy' ? 'Mortality policy saved.' : 'Quarantine policy saved.',
      });
      qc.setQueryData(['livestock-settings', tenantId], s);
    },
    onError: (e, v) => {
      setNotice(null);
      setError({ part: v.part, message: failureMessage(e) });
    },
  });

  if (settings.isLoading) return <Loading />;
  if (settings.isError || !settings.data) return <Alert>{errorMessage(settings.error)}</Alert>;
  const s = settings.data;

  const saveQuarantine = () => {
    try {
      const days = parseHeads(defaultDays);
      if (days === null || days > 180) throw new Error('Default days: enter a whole number from 1 to 180.');
      const body = groups.map((g) => {
        let d: number | null = null;
        if (g.days.trim()) {
          d = parseHeads(g.days);
          if (d === null || d > 180)
            throw new Error(`${g.label}: enter days from 1 to 180, or leave it empty.`);
        }
        return { group: g.group, quarantineDays: d, waived: g.waived };
      });
      save.mutate({
        part: 'quarantine',
        body: {
          defaultQuarantineDays: days,
          groups: body,
          ...(breeding ? { bredQuarantine } : {}),
        },
      });
    } catch (e) {
      setNotice(null);
      setError({ part: 'quarantine', message: failureMessage(e) });
    }
  };

  return (
    <>
      <PageHeader
        title="Livestock settings"
        description="How mortality is costed and how long new animals stay in quarantine."
      />
      <div className="space-y-6">
        <Card
          title="Mortality policy"
          description="What happens to the cost of animals that die. It applies to deaths recorded from now on."
        >
          <FormShell onSubmit={() => save.mutate({ part: 'policy', body: { mortalityPolicy: policy } })}>
            {error?.part === 'policy' && <Alert>{error.message}</Alert>}
            {notice?.part === 'policy' && <Alert kind="success">{notice.message}</Alert>}
            <div className="space-y-3">
              {(Object.keys(MORTALITY_POLICIES) as MortalityPolicy[]).map((k) => (
                <label key={k} className="flex items-start gap-2.5 text-sm">
                  <input
                    type="radio"
                    name="mortality-policy"
                    value={k}
                    checked={policy === k}
                    disabled={!access.accounts}
                    onChange={() => setPolicy(k)}
                    className="mt-0.5 size-4 accent-brand-600"
                  />
                  <span>
                    <span className="font-medium">
                      {MORTALITY_POLICIES[k]}
                      {k === 'expense' && ' (default)'}
                    </span>
                    <span className="block text-ink-muted">
                      {k === 'expense'
                        ? 'The dead animals’ cost is booked as a mortality loss at once; the survivors keep their unit cost.'
                        : 'Nothing is booked when animals die; their cost is spread over the survivors, whose unit cost rises. A batch that dies out entirely still books what is left as a loss.'}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            <div className="rounded-md border border-line bg-canvas p-3 text-sm">
              <p className="font-medium">Example: 100 guppies bought at ₱10 each (₱1,000), and 5 die.</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-ink-muted">
                <li>
                  Expense as loss: ₱50 is booked as a mortality loss; the 95 survivors stay at ₱10 each
                  (₱950).
                </li>
                <li>
                  Absorb into survivors: nothing is booked now; the 95 survivors carry the full ₱1,000, about
                  ₱10.53 each, so the cost shows up in the margin when they are sold.
                </li>
              </ul>
            </div>
            {access.accounts ? (
              <Button
                type="submit"
                busy={save.isPending && save.variables?.part === 'policy'}
                disabled={policy === s.mortalityPolicy}
              >
                Save policy
              </Button>
            ) : (
              <p className="text-sm text-ink-muted">
                Changing the mortality policy needs the chart of accounts permission.
              </p>
            )}
          </FormShell>
        </Card>

        <Card
          title="Quarantine"
          description="New batches start in quarantine for these days unless the group is waived. Quarantined animals cannot be sold."
        >
          <FormShell onSubmit={saveQuarantine}>
            {error?.part === 'quarantine' && <Alert>{error.message}</Alert>}
            {notice?.part === 'quarantine' && <Alert kind="success">{notice.message}</Alert>}
            <Field label="Default days" hint="Used by every group without its own days.">
              <Input
                value={defaultDays}
                onChange={(e) => setDefaultDays(e.target.value)}
                inputMode="numeric"
                disabled={!access.manage}
                className="w-32"
                required
              />
            </Field>
            <Table head={['Species group', 'Days', 'In effect', 'Waived']}>
              {groups.map((g, i) => {
                const effective = s.groups.find((x) => x.group === g.group);
                return (
                  <tr key={g.group}>
                    <Td className="font-medium">{g.label}</Td>
                    <Td>
                      <Input
                        aria-label={`Quarantine days for ${g.label}`}
                        placeholder="Default"
                        value={g.days}
                        onChange={(e) =>
                          setGroups(groups.map((x, j) => (j === i ? { ...x, days: e.target.value } : x)))
                        }
                        inputMode="numeric"
                        disabled={!access.manage || g.waived}
                        className="w-28"
                      />
                    </Td>
                    <Td className="text-ink-muted">
                      {effective?.waived ? 'Waived' : `${effective?.effectiveDays ?? '—'} days`}
                    </Td>
                    <Td>
                      <Checkbox
                        label="No quarantine"
                        checked={g.waived}
                        disabled={!access.manage}
                        onChange={(e) =>
                          setGroups(groups.map((x, j) => (j === i ? { ...x, waived: e.target.checked } : x)))
                        }
                      />
                    </Td>
                  </tr>
                );
              })}
            </Table>
            {breeding && (
              <Checkbox
                label="Quarantine offspring released from breeding"
                description="Bred animals usually come from your own healthy stock, so they are released saleable. Turn this on to start them in quarantine for their group's days instead."
                checked={bredQuarantine}
                disabled={!access.manage}
                onChange={(e) => setBredQuarantine(e.target.checked)}
              />
            )}
            {access.manage ? (
              <Button type="submit" busy={save.isPending && save.variables?.part === 'quarantine'}>
                Save quarantine policy
              </Button>
            ) : (
              <p className="text-sm text-ink-muted">
                Changing the quarantine policy needs the livestock management permission.
              </p>
            )}
          </FormShell>
        </Card>
      </div>
    </>
  );
}
