import { JOB_STATUSES, SERVICE_KINDS, type TechnicianJob } from '@abos/contracts';
import { useRouter } from 'expo-router';
import { View } from 'react-native';
import { Badge, Button, Card, Empty, Loading, Muted, Notice, Row, Screen } from '../../src/components/ui';
import { useAuth } from '../../src/lib/auth';
import { localJobState } from '../../src/lib/outbox';
import { useSync } from '../../src/lib/sync';
import { dateTimeIn, groupJobs, timeIn } from '../../src/lib/work';

/** Today's and upcoming jobs from the pack on this device, with what the device knows beyond it. */
export default function Jobs() {
  const router = useRouter();
  const { online } = useAuth();
  const { pack, outbox, owner, loadingPack, lastError, refreshPack } = useSync();

  if (!pack && loadingPack) return <Loading label="Downloading your jobs" />;
  if (!pack)
    return (
      <Screen refreshing={loadingPack} onRefresh={() => void refreshPack()}>
        {lastError ? <Notice text={`Your jobs could not be downloaded: ${lastError}`} /> : null}
        <Empty title="No jobs on this device yet">
          Connect to the internet and download your jobs. After that they stay on this device.
        </Empty>
        <Button title="Download jobs" onPress={() => void refreshPack()} busy={loadingPack} />
      </Screen>
    );

  const tz = pack.tenant.timeZone;
  const groups = groupJobs(pack.jobs, tz);
  const row = (j: TechnicianJob, withDay: boolean) => {
    const local = owner ? localJobState(outbox, owner, j.id) : null;
    const status = local?.completed
      ? { text: local.waiting ? 'Completed, not sent' : 'Completed', tone: 'success' as const }
      : local?.started || j.status === 'in_progress'
        ? { text: JOB_STATUSES.in_progress, tone: 'brand' as const }
        : { text: JOB_STATUSES[j.status], tone: 'neutral' as const };
    const when = withDay ? dateTimeIn(j.scheduledStart, tz) : timeIn(j.scheduledStart, tz);
    return (
      <Row
        key={j.id}
        title={`${when} · ${j.customer.name}`}
        subtitle={[`${j.number} · ${SERVICE_KINDS[j.kind]}`, j.title, j.address].filter(Boolean).join('\n')}
        onPress={() => router.push(`/job/${j.id}`)}
        right={
          <View style={{ gap: 4, alignItems: 'flex-end' }}>
            <Badge text={status.text} tone={status.tone} />
            {local?.rejected ? <Badge text="Needs attention" tone="danger" /> : null}
            {local?.conflict ? <Badge text="Sent to the office" tone="warn" /> : null}
          </View>
        }
      />
    );
  };

  return (
    <Screen refreshing={loadingPack} onRefresh={() => void refreshPack()}>
      {!online || lastError ? (
        <Notice
          kind="info"
          text={`Offline: showing the jobs downloaded ${dateTimeIn(pack.generatedAt, tz)}. Work you record is kept and sent when you are back online.`}
        />
      ) : (
        <Muted>
          {pack.tenant.name} · updated {dateTimeIn(pack.generatedAt, tz)}
        </Muted>
      )}
      {groups.overdue.length > 0 ? (
        <Card title="Earlier, still open">{groups.overdue.map((j) => row(j, true))}</Card>
      ) : null}
      <Card title="Today">
        {groups.today.length > 0 ? groups.today.map((j) => row(j, false)) : <Empty title="No jobs today" />}
      </Card>
      <Card title="Upcoming">
        {groups.upcoming.length > 0 ? (
          groups.upcoming.map((j) => row(j, true))
        ) : (
          <Empty title="Nothing scheduled">Jobs for the next seven days appear here.</Empty>
        )}
      </Card>
    </Screen>
  );
}
