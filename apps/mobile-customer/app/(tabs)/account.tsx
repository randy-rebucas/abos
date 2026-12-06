import { useState } from 'react';
import { Badge, Button, Card, Muted, Notice, Screen } from '../../src/components/ui';
import { api } from '../../src/lib/api';
import { useAuth } from '../../src/lib/auth';
import { useAction } from '../../src/lib/hooks';
import { type PushState, registerPush } from '../../src/lib/push';

function pushText(s: PushState): { text: string; kind: 'info' | 'success' | 'error' } {
  if (s.kind === 'denied')
    return {
      kind: 'error',
      text: 'Notifications are off for this app. Turn them on in your phone’s Settings.',
    };
  if (s.kind === 'unavailable') return { kind: 'info', text: s.reason };
  return s.serverSends
    ? { kind: 'success', text: 'Push notifications are on for this phone.' }
    : {
        kind: 'info',
        text: 'This phone is registered, but ABOS is not sending push notifications yet. Reminders still arrive in the Inbox.',
      };
}

export default function Account() {
  const { me, signOut, reload } = useAuth();
  const [push, setPush] = useState<PushState | null>(null);
  const [sent, setSent] = useState(false);
  const enablePush = useAction(registerPush);
  const resend = useAction(() => api('/auth/resend-verification', { method: 'POST' }));
  const out = useAction(signOut);
  if (!me) return null;
  const p = push ? pushText(push) : null;

  return (
    <Screen>
      <Card title={me.user.name}>
        <Muted>{me.user.email}</Muted>
        {me.user.emailVerified ? (
          <Badge tone="success" text="Email confirmed" />
        ) : (
          <>
            <Badge tone="warn" text="Email not confirmed" />
            <Muted>
              Confirm your email to link a shop or share an aquarium. Open the link we emailed you, then tap
              “I have confirmed”.
            </Muted>
            {resend.error ? <Notice text={resend.error} /> : null}
            {sent ? <Notice kind="success" text="We sent a new link." /> : null}
            <Button
              title="Send the link again"
              variant="secondary"
              busy={resend.busy}
              onPress={async () => {
                if (await resend.run()) setSent(true);
              }}
            />
            <Button title="I have confirmed" variant="secondary" onPress={() => void reload()} />
          </>
        )}
      </Card>
      <Card title="Notifications">
        <Muted>
          Reminders and shop notices always arrive in the Inbox. Push also shows them on this phone.
        </Muted>
        {p ? <Notice kind={p.kind} text={p.text} /> : null}
        {enablePush.error ? <Notice text={enablePush.error} /> : null}
        <Button
          title="Turn on push notifications"
          variant="secondary"
          busy={enablePush.busy}
          onPress={async () => {
            const r = await enablePush.run();
            if (r) setPush(r.value);
          }}
        />
      </Card>
      <Card>
        <Muted>
          Your aquariums, reminders and notes are private to your account. A shop sees only what you share.
        </Muted>
        <Button title="Sign out" variant="danger" busy={out.busy} onPress={() => void out.run()} />
      </Card>
    </Screen>
  );
}
