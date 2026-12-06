import { MAINTENANCE_TASKS, type MaintenanceTask } from '@abos/contracts';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Button, Card, Choice, Field, Notice, Screen } from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import { keys, useAction } from '../../../src/lib/hooks';

export default function LogMaintenance() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [task, setTask] = useState<MaintenanceTask>('water_change');
  const [notes, setNotes] = useState('');
  const save = useAction(
    () =>
      api(`/me/aquariums/${id}/maintenance`, { method: 'POST', body: { task, notes: notes.trim() || null } }),
    [keys.maintenance(id)],
  );
  return (
    <Screen>
      <Card>
        <Choice label="What you did" options={MAINTENANCE_TASKS} value={task} onChange={setTask} />
        <Field label="Notes" value={notes} onChangeText={setNotes} multiline placeholder="Changed 25%" />
        {save.error ? <Notice text={save.error} /> : null}
        <Button
          title="Log it now"
          busy={save.busy}
          onPress={async () => {
            if (await save.run()) router.back();
          }}
        />
      </Card>
    </Screen>
  );
}
