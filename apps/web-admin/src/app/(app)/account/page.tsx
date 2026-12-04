'use client';

import type { SessionItem } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { type FormEvent, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Field, Input, PageHeader, Table, Td } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';

function PasswordCard() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [message, setMessage] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const change = useMutation({
    mutationFn: () =>
      api('/auth/password', {
        method: 'POST',
        body: { currentPassword: current, newPassword: next },
        tenant: false,
      }),
    onSuccess: () => {
      setCurrent('');
      setNext('');
      setMessage({ kind: 'success', text: 'Password changed. Your other sessions were signed out.' });
    },
    onError: (e) => setMessage({ kind: 'error', text: errorMessage(e) }),
  });
  return (
    <Card title="Password">
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          change.mutate();
        }}
        className="grid max-w-md gap-4"
      >
        {message && <Alert kind={message.kind}>{message.text}</Alert>}
        <Field label="Current password">
          <Input
            type="password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            autoComplete="current-password"
            required
          />
        </Field>
        <Field label="New password" hint="At least 12 characters.">
          <Input
            type="password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            autoComplete="new-password"
            minLength={12}
            required
          />
        </Field>
        <div>
          <Button type="submit" busy={change.isPending}>
            Change password
          </Button>
        </div>
      </form>
    </Card>
  );
}

function MfaCard() {
  const auth = useAuth();
  const enabled = auth.me?.user.mfaEnabled ?? false;
  const [setup, setSetup] = useState<{ otpauthUrl: string; secret: string } | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (setup) QRCode.toDataURL(setup.otpauthUrl, { margin: 1, width: 192 }).then(setQr, () => setQr(null));
  }, [setup]);

  const start = useMutation({
    mutationFn: () =>
      api<{ otpauthUrl: string; secret: string }>('/auth/mfa/setup', { method: 'POST', tenant: false }),
    onSuccess: (s) => {
      setSetup(s);
      setError(null);
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const enable = useMutation({
    mutationFn: () =>
      api<{ recoveryCodes: string[] }>('/auth/mfa/enable', { method: 'POST', body: { code }, tenant: false }),
    onSuccess: async (r) => {
      setCodes(r.recoveryCodes);
      setSetup(null);
      setCode('');
      await auth.reload();
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const disable = useMutation({
    mutationFn: () => api('/auth/mfa/disable', { method: 'POST', body: { password, code }, tenant: false }),
    onSuccess: async () => {
      setPassword('');
      setCode('');
      await auth.reload();
    },
    onError: (e) => setError(errorMessage(e)),
  });

  return (
    <Card
      title="Two-step verification"
      description="A code from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password) at every sign-in."
      actions={<Badge tone={enabled ? 'success' : 'warn'}>{enabled ? 'On' : 'Off'}</Badge>}
    >
      <div className="max-w-md space-y-4">
        {error && <Alert>{error}</Alert>}
        {codes && (
          <Alert kind="success">
            <p className="font-medium">
              Save these recovery codes somewhere safe. Each works once, and they are shown only now.
            </p>
            <ul className="mt-2 grid grid-cols-2 gap-1 font-mono text-sm">
              {codes.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </Alert>
        )}
        {!enabled && !setup && (
          <Button onClick={() => start.mutate()} busy={start.isPending}>
            Set up two-step verification
          </Button>
        )}
        {!enabled && setup && (
          <form
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              enable.mutate();
            }}
            className="space-y-4"
          >
            <p className="text-sm">
              Scan this code with your authenticator app, then enter the 6-digit code it shows.
            </p>
            {qr && (
              <img
                src={qr}
                alt="QR code for your authenticator app"
                width={192}
                height={192}
                className="rounded border border-line"
              />
            )}
            <p className="text-xs text-ink-muted">
              Can&apos;t scan? Enter this key: <span className="font-mono">{setup.secret}</span>
            </p>
            <Field label="Code">
              <Input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                inputMode="numeric"
                pattern="\d{6}"
                autoComplete="one-time-code"
                required
              />
            </Field>
            <Button type="submit" busy={enable.isPending}>
              Turn on
            </Button>
          </form>
        )}
        {enabled && (
          <form
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              disable.mutate();
            }}
            className="space-y-4"
          >
            <p className="text-sm text-ink-muted">
              To turn it off, confirm your password and a current code.
            </p>
            <Field label="Password">
              <Input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                required
              />
            </Field>
            <Field label="Code">
              <Input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                inputMode="numeric"
                pattern="\d{6}"
                required
              />
            </Field>
            <Button type="submit" variant="danger" busy={disable.isPending}>
              Turn off
            </Button>
          </form>
        )}
      </div>
    </Card>
  );
}

function SessionsCard() {
  const qc = useQueryClient();
  const sessions = useQuery({
    queryKey: ['sessions'],
    queryFn: () => api<{ items: SessionItem[] }>('/auth/sessions', { tenant: false }),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/auth/sessions/${id}`, { method: 'DELETE', tenant: false }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sessions'] }),
  });
  return (
    <Card title="Where you are signed in">
      <Table head={['Device', 'Last active', '']}>
        {sessions.data?.items.map((s) => (
          <tr key={s.id}>
            <Td>
              <div className="max-w-sm truncate">{s.userAgent ?? 'Unknown device'}</div>
              <div className="text-xs text-ink-muted">{s.ip ?? ''}</div>
            </Td>
            <Td>{new Date(s.lastUsedAt).toLocaleString()}</Td>
            <Td className="text-right">
              {s.current ? (
                <Badge tone="brand">This device</Badge>
              ) : (
                <Button variant="secondary" onClick={() => revoke.mutate(s.id)}>
                  Sign out
                </Button>
              )}
            </Td>
          </tr>
        ))}
      </Table>
    </Card>
  );
}

export default function AccountPage() {
  const { me } = useAuth();
  const [resent, setResent] = useState(false);
  if (!me) return null;
  return (
    <>
      <PageHeader title="Your account" description={`${me.user.name} · ${me.user.email}`} />
      <div className="space-y-6">
        {!me.user.emailVerified && (
          <Alert kind="info">
            Your email address is not confirmed.{' '}
            {resent ? (
              'A new link is on its way.'
            ) : (
              <button
                type="button"
                className="font-medium underline"
                onClick={async () => {
                  await api('/auth/resend-verification', { method: 'POST', tenant: false }).catch(
                    () => undefined,
                  );
                  setResent(true);
                }}
              >
                Send the link again
              </button>
            )}
          </Alert>
        )}
        <MfaCard />
        <PasswordCard />
        <SessionsCard />
      </div>
    </>
  );
}
