import {
  type AquariumSummary,
  MAINTENANCE_TASKS,
  type MaintenanceTask,
  REMINDER_KINDS,
  type ReminderKind,
  reminderTitle,
} from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Button, Card, Choice, Field, Muted, Notice, Screen } from '../../src/components/ui';
import { api } from '../../src/lib/api';
import { buildSchedule, deviceTimeZone, todayIn } from '../../src/lib/forms';
import { keys, useAction } from '../../src/lib/hooks';

const DEFAULT_EVERY: Record<ReminderKind, string> = {
  feeding: '1',
  maintenance: '7',
  water_test: '7',
  custom: '1',
};
const DEFAULT_TIMES: Record<ReminderKind, string> = {
  feeding: '08:00, 18:00',
  maintenance: '10:00',
  water_test: '10:00',
  custom: '09:00',
};

export default function NewReminder() {
  const router = useRouter();
  const timeZone = deviceTimeZone();
  const aquariums = useQuery({
    queryKey: keys.aquariums,
    queryFn: () => api<{ items: AquariumSummary[] }>('/me/aquariums'),
  });
  const [kind, setKind] = useState<ReminderKind>('feeding');
  const [task, setTask] = useState<MaintenanceTask>('water_change');
  const [aquariumId, setAquariumId] = useState<string>('none');
  const [title, setTitle] = useState('');
  const [every, setEvery] = useState(DEFAULT_EVERY.feeding);
  const [times, setTimes] = useState(DEFAULT_TIMES.feeding);
  const [startsOn, setStartsOn] = useState(todayIn(timeZone));
  const [local, setLocal] = useState<string | null>(null);
  const save = useAction((body: unknown) => api('/me/reminders', { method: 'POST', body }), [keys.reminders]);

  const options: Record<string, string> = { none: 'No aquarium' };
  for (const a of aquariums.data?.items ?? []) options[a.id] = a.name;

  function changeKind(k: ReminderKind) {
    setKind(k);
    setEvery(DEFAULT_EVERY[k]);
    setTimes(DEFAULT_TIMES[k]);
  }

  async function submit() {
    const schedule = buildSchedule(every, times, startsOn, timeZone);
    if (!schedule.ok) return setLocal(schedule.error);
    const aq = aquariumId === 'none' ? null : aquariumId;
    if (kind === 'maintenance' && !aq) return setLocal('Choose the aquarium for a maintenance reminder.');
    setLocal(null);
    const t = kind === 'maintenance' ? task : null;
    const body = {
      kind,
      task: t,
      aquariumId: aq,
      title: title.trim() || reminderTitle(kind, t),
      schedule: schedule.value,
      notes: null,
    };
    if (await save.run(body)) router.back();
  }

  return (
    <Screen>
      <Card>
        <Choice label="Reminder for" options={REMINDER_KINDS} value={kind} onChange={changeKind} />
        {kind === 'maintenance' ? (
          <Choice label="Task" options={MAINTENANCE_TASKS} value={task} onChange={setTask} />
        ) : null}
        <Choice label="Aquarium" options={options} value={aquariumId} onChange={setAquariumId} />
        <Field
          label="Title (optional)"
          value={title}
          onChangeText={setTitle}
          placeholder={reminderTitle(kind, kind === 'maintenance' ? task : null)}
        />
        <Field label="Every how many days" value={every} onChangeText={setEvery} keyboardType="number-pad" />
        <Field
          label="Times"
          value={times}
          onChangeText={setTimes}
          hint="24-hour times, separated by commas, such as 08:00, 18:00."
          keyboardType="numbers-and-punctuation"
        />
        <Field
          label="Starting on"
          value={startsOn}
          onChangeText={setStartsOn}
          placeholder="YYYY-MM-DD"
          keyboardType="numbers-and-punctuation"
        />
        <Muted>Times are in this phone's time zone: {timeZone}.</Muted>
        {kind === 'maintenance' ? (
          <Muted>Marking it done records the task in the aquarium's maintenance log.</Muted>
        ) : null}
        {local || save.error ? <Notice text={(local ?? save.error)!} /> : null}
        <Button title="Save reminder" onPress={() => void submit()} busy={save.busy} />
      </Card>
    </Screen>
  );
}
