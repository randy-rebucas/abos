import { PHOTO_KINDS, SYNC_ISSUE_KINDS } from '@abos/contracts';
import { useRouter } from 'expo-router';
import { Alert, View } from 'react-native';
import { Badge, Button, Card, Empty, Muted, Notice, Row, Screen } from '../../src/components/ui';
import { counts, type OutboxItem } from '../../src/lib/outbox';
import { useSync } from '../../src/lib/sync';

const STATUS = {
  pending: { text: 'Waiting to send', tone: 'neutral' },
  done: { text: 'Sent', tone: 'success' },
  conflict: { text: 'Sent to the office', tone: 'warn' },
  rejected: { text: 'Refused', tone: 'danger' },
} as const;

/** The outbox: what waits, what the office has to look at, and what was refused and needs the person. */
export default function Sync() {
  const router = useRouter();
  const { outbox, owner, pack, syncing, lastError, lastSyncAt, syncNow, retryItem, dropItem } = useSync();
  if (!owner) return <Empty title="Choose a shop first" />;
  const mine = outbox.filter((i) => i.userId === owner.userId && i.tenantId === owner.tenantId).reverse();
  const c = counts(outbox, owner);
  const jobName = (jobId: string) => {
    const j = pack?.jobs.find((x) => x.id === jobId);
    return j ? `${j.number} · ${j.customer.name}` : 'Job';
  };

  function confirmDrop(i: OutboxItem) {
    Alert.alert(
      'Drop this item?',
      i.type === 'photo'
        ? 'The photo is removed from this device and never sent.'
        : 'This record is removed from this device and never sent. The work it describes is lost.',
      [
        { text: 'Keep', style: 'cancel' },
        { text: 'Drop', style: 'destructive', onPress: () => dropItem(i.clientUuid) },
      ],
    );
  }

  const title = (i: OutboxItem) =>
    i.type === 'photo'
      ? `Photo (${PHOTO_KINDS[i.kind]})`
      : i.record.complete
        ? 'Completed job'
        : 'Started job';

  return (
    <Screen refreshing={syncing} onRefresh={() => void syncNow()}>
      <Card>
        <Muted>
          {c.pending === 0
            ? 'Nothing waits to be sent.'
            : `${c.pending} item(s) wait to be sent. They are kept on this device until the server has them.`}
        </Muted>
        {lastSyncAt ? <Muted>Last sent {new Date(lastSyncAt).toLocaleString()}</Muted> : null}
        {lastError ? <Notice text={`Could not send: ${lastError}. The app tries again by itself.`} /> : null}
        <Button title="Sync now" onPress={() => void syncNow()} busy={syncing} />
      </Card>
      {mine.length === 0 ? (
        <Empty title="No work recorded yet">
          Records and photos you take for jobs appear here until they are sent.
        </Empty>
      ) : (
        <Card title="Recorded on this device">
          {mine.map((i) => (
            <View key={i.clientUuid} style={{ gap: 6, paddingBottom: 8 }}>
              <Row
                title={title(i)}
                subtitle={`${jobName(i.jobId)} · ${new Date(i.createdAt).toLocaleString()}`}
                right={<Badge text={STATUS[i.status].text} tone={STATUS[i.status].tone} />}
              />
              {i.status === 'pending' && i.error ? (
                <Muted>
                  Last attempt: {i.error.message} ({i.attempts} attempt{i.attempts === 1 ? '' : 's'})
                </Muted>
              ) : null}
              {i.status === 'conflict' ? (
                <Notice
                  kind="info"
                  text={`The job changed while you were offline, so the office decides what to keep. ${i.issues
                    .map((x) => SYNC_ISSUE_KINDS[x.kind as keyof typeof SYNC_ISSUE_KINDS] ?? x.kind)
                    .join('; ')}`}
                />
              ) : null}
              {i.status === 'done' && i.issues.some((x) => x.kind === 'stock_shortfall') ? (
                <Notice
                  kind="info"
                  text="Saved. Some materials were more than the stock on record; the office will check them."
                />
              ) : null}
              {i.status === 'rejected' ? (
                <>
                  <Notice text={i.error?.message ?? 'The server refused this item.'} />
                  {i.type === 'record' && i.record.complete && pack?.jobs.some((j) => j.id === i.jobId) ? (
                    <Button
                      title="Fix and send again"
                      onPress={() => router.push(`/job/${i.jobId}/complete?fix=${i.clientUuid}`)}
                    />
                  ) : null}
                  <Button
                    title="Send again as it is"
                    variant="secondary"
                    onPress={() => retryItem(i.clientUuid)}
                  />
                  <Button title="Drop" variant="danger" onPress={() => confirmDrop(i)} />
                </>
              ) : null}
            </View>
          ))}
        </Card>
      )}
    </Screen>
  );
}
