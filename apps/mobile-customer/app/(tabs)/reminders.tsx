import { REMINDER_KINDS, type ReminderView } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Alert, View } from 'react-native';
import { Badge, Button, Card, Empty, Loading, Muted, Notice, Screen } from '../../src/components/ui';
import { api } from '../../src/lib/api';
import { errorText } from '../../src/lib/client';
import { formatDateTime } from '../../src/lib/forms';
import { keys, useAction } from '../../src/lib/hooks';
import { space } from '../../src/theme';

function scheduleText(r: ReminderView): string {
  const every = r.schedule.everyDays === 1 ? 'Every day' : `Every ${r.schedule.everyDays} days`;
  return `${every} at ${r.schedule.times.join(', ')}`;
}

export default function Reminders() {
  const router = useRouter();
  const q = useQuery({
    queryKey: keys.reminders,
    queryFn: () => api<{ items: ReminderView[] }>('/me/reminders'),
  });
  const refresh = [keys.reminders, keys.aquariums] as const;
  const done = useAction(
    (id: string) => api(`/me/reminders/${id}/done`, { method: 'POST', body: { notes: null } }),
    refresh,
  );
  const toggle = useAction(
    (r: ReminderView) => api(`/me/reminders/${r.id}`, { method: 'PATCH', body: { active: !r.active } }),
    refresh,
  );
  const remove = useAction((id: string) => api(`/me/reminders/${id}`, { method: 'DELETE' }), refresh);
  const error = done.error ?? toggle.error ?? remove.error;

  return (
    <Screen refreshing={q.isRefetching} onRefresh={() => void q.refetch()}>
      {q.isPending ? <Loading /> : null}
      {q.error ? <Notice text={errorText(q.error)} /> : null}
      {error ? <Notice text={error} /> : null}
      {q.data && q.data.items.length === 0 ? (
        <Empty title="No reminders">
          Set reminders for feeding, water changes and tests. They use this phone's time zone.
        </Empty>
      ) : null}
      {q.data?.items.map((r) => (
        <Card
          key={r.id}
          title={r.title}
          right={
            <Badge
              tone={r.active ? 'brand' : 'neutral'}
              text={r.active ? REMINDER_KINDS[r.kind] : 'Paused'}
            />
          }
        >
          <Muted>
            {[r.aquarium?.name, scheduleText(r), r.schedule.timeZone].filter(Boolean).join(' · ')}
          </Muted>
          {r.active && r.nextDueAt ? <Muted>Next: {formatDateTime(r.nextDueAt)}</Muted> : null}
          {r.lastDoneAt ? <Muted>Last done: {formatDateTime(r.lastDoneAt)}</Muted> : null}
          <View style={{ flexDirection: 'row', gap: space.sm, flexWrap: 'wrap' }}>
            {r.active ? (
              <Button
                title={r.kind === 'maintenance' ? 'Done (logs it)' : 'Done'}
                onPress={() => void done.run(r.id)}
              />
            ) : null}
            <Button
              title={r.active ? 'Pause' : 'Resume'}
              variant="secondary"
              onPress={() => void toggle.run(r)}
            />
            <Button
              title="Delete"
              variant="danger"
              onPress={() =>
                Alert.alert(`Delete "${r.title}"?`, undefined, [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Delete', style: 'destructive', onPress: () => void remove.run(r.id) },
                ])
              }
            />
          </View>
        </Card>
      ))}
      <Button title="New reminder" onPress={() => router.push('/reminder/new')} />
    </Screen>
  );
}
