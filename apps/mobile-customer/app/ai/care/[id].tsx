import type { AssistantSource, CustomerThread } from '@abos/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, Pressable, Text, View } from 'react-native';
import { Badge, Button, Card, Field, Loading, Muted, Notice, Screen } from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import { citedSources } from '../../../src/lib/ai';
import { errorText } from '../../../src/lib/client';
import { formatDate, formatDateTime } from '../../../src/lib/forms';
import { keys, useAction } from '../../../src/lib/hooks';
import { colors, space } from '../../../src/theme';

type Message = CustomerThread['messages'][number];

function SourceList({ sources }: { sources: AssistantSource[] }) {
  return (
    <View style={{ gap: space.sm }}>
      {sources.map((s) => (
        <View key={s.id} style={{ gap: 2 }}>
          <Text style={{ color: colors.ink, fontWeight: '600' }}>
            [{s.id}] {s.title}
            {s.version ? ` (version ${s.version})` : ''}
          </Text>
          {s.detail ? <Muted>{s.detail}</Muted> : null}
          {s.references.map((r, i) => (
            <Muted key={i}>
              Reference: {r.title}
              {r.url ? ` (${r.url})` : ''}
            </Muted>
          ))}
        </View>
      ))}
    </View>
  );
}

function AssistantMessage({ m, onAsk }: { m: Message; onAsk: (q: string) => void }) {
  const [open, setOpen] = useState(false);
  const a = m.answer;
  return (
    <Card title="Answer" right={<Muted>{formatDateTime(m.createdAt)}</Muted>}>
      {a ? (
        <>
          {a.statements.map((s, i) => (
            <View key={i} style={{ gap: 2 }}>
              <Text style={{ color: colors.ink, fontSize: 15 }}>{s.text}</Text>
              <Muted>
                Sources:{' '}
                {citedSources(s.sources, m.sources)
                  .map((src) => `[${src.id}] ${src.title}`)
                  .join('; ') || s.sources.join(', ')}
              </Muted>
            </View>
          ))}
          {a.missingKnowledge.length > 0 ? (
            <>
              <Muted>Not in the published knowledge or your records:</Muted>
              {a.missingKnowledge.map((k, i) => (
                <Muted key={i}>• {k}</Muted>
              ))}
            </>
          ) : null}
          {a.notices.map((n, i) => (
            <Notice key={i} kind="info" text={n} />
          ))}
          {a.suggestedQuestions.length > 0 ? (
            <>
              <Muted>You could also ask:</Muted>
              {a.suggestedQuestions.map((q, i) => (
                <Pressable key={i} accessibilityRole="button" onPress={() => onAsk(q)}>
                  <Text style={{ color: colors.brand700 }}>{q}</Text>
                </Pressable>
              ))}
            </>
          ) : null}
        </>
      ) : (
        <Muted>{m.text ?? 'No answer could be given.'}</Muted>
      )}
      {m.sources.length > 0 ? (
        <>
          <Button
            title={open ? 'Hide sources' : `Show sources (${m.sources.length})`}
            variant="secondary"
            onPress={() => setOpen((o) => !o)}
          />
          {open ? <SourceList sources={m.sources} /> : null}
        </>
      ) : null}
    </Card>
  );
}

/** One care question and its follow-ups; every statement names the sources it rests on. */
export default function CareThreadScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const [message, setMessage] = useState('');
  const q = useQuery({
    queryKey: keys.careThread(id),
    queryFn: () => api<CustomerThread>(`/me/care/threads/${id}`),
  });
  const send = useAction(
    async (text: string) => {
      const t = await api<CustomerThread>(`/me/care/threads/${id}/messages`, {
        method: 'POST',
        body: { message: text },
      });
      qc.setQueryData(keys.careThread(id), t);
      return t;
    },
    [keys.careThreads, keys.shops],
  );
  const remove = useAction(() => api(`/me/care/threads/${id}`, { method: 'DELETE' }), [keys.careThreads]);

  if (q.isPending) return <Loading />;
  if (q.error) return <Notice text={errorText(q.error)} />;
  const t = q.data;

  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      <Stack.Screen options={{ title: t.title }} />
      <Muted>
        {[
          t.shop ? `AI from ${t.shop.name}` : null,
          t.aquarium?.name,
          t.species ? (t.species.commonName ?? t.species.scientificName) : null,
          `kept until ${formatDate(t.expiresAt)}`,
        ]
          .filter(Boolean)
          .join(' · ')}
      </Muted>
      {t.messages.map((m) =>
        m.role === 'user' ? (
          <Card key={m.id} title="You asked" right={<Badge text={formatDateTime(m.createdAt)} />}>
            <Text style={{ color: colors.ink, fontSize: 15 }}>{m.text}</Text>
          </Card>
        ) : (
          <AssistantMessage key={m.id} m={m} onAsk={setMessage} />
        ),
      )}
      <Card>
        <Field
          label="Follow-up question"
          value={message}
          onChangeText={setMessage}
          multiline
          maxLength={2000}
        />
        {send.error ? <Notice text={send.error} /> : null}
        <Button
          title="Send"
          busy={send.busy}
          disabled={!message.trim()}
          onPress={() => void send.run(message.trim()).then((ok) => ok && setMessage(''))}
        />
      </Card>
      {remove.error ? <Notice text={remove.error} /> : null}
      <Button
        title="Delete this conversation"
        variant="danger"
        busy={remove.busy}
        onPress={() =>
          Alert.alert('Delete this conversation?', 'It is deleted for good.', [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Delete',
              style: 'destructive',
              onPress: () => void remove.run().then((ok) => ok && router.back()),
            },
          ])
        }
      />
    </Screen>
  );
}
