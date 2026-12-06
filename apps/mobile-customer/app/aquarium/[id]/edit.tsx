import type { AquariumDetail, CreateAquariumRequest } from '@abos/contracts';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Alert } from 'react-native';
import { AquariumForm } from '../../../src/components/aquarium-form';
import { Button, Loading, Notice, Screen } from '../../../src/components/ui';
import { api } from '../../../src/lib/api';
import { errorText } from '../../../src/lib/client';
import { keys, useAction } from '../../../src/lib/hooks';

export default function EditAquarium() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const q = useQuery({
    queryKey: keys.aquarium(id),
    queryFn: () => api<AquariumDetail>(`/me/aquariums/${id}`),
  });
  const save = useAction(
    (body: CreateAquariumRequest) => api(`/me/aquariums/${id}`, { method: 'PATCH', body }),
    [keys.aquariums],
  );
  const remove = useAction(
    () => api(`/me/aquariums/${id}`, { method: 'DELETE' }),
    [keys.aquariums, keys.reminders],
  );

  if (q.isPending) return <Loading />;
  if (q.error) return <Notice text={errorText(q.error)} />;
  return (
    <Screen>
      <AquariumForm
        initial={q.data}
        submitLabel="Save"
        busy={save.busy}
        error={save.error}
        onSubmit={async (v) => {
          if (await save.run(v)) router.back();
        }}
      />
      {remove.error ? <Notice text={remove.error} /> : null}
      <Button
        title="Delete aquarium"
        variant="danger"
        busy={remove.busy}
        onPress={() =>
          Alert.alert(
            'Delete this aquarium?',
            'Its water tests, livestock, equipment, maintenance and reminders are deleted too, and shops lose access to it. This cannot be undone.',
            [
              { text: 'Cancel', style: 'cancel' },
              {
                text: 'Delete',
                style: 'destructive',
                onPress: async () => {
                  if (await remove.run()) router.dismissTo('/');
                },
              },
            ],
          )
        }
      />
    </Screen>
  );
}
