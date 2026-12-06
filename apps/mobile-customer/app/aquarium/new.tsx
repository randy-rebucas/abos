import type { CreateAquariumRequest } from '@abos/contracts';
import { useRouter } from 'expo-router';
import { AquariumForm } from '../../src/components/aquarium-form';
import { Screen } from '../../src/components/ui';
import { api } from '../../src/lib/api';
import { keys, useAction } from '../../src/lib/hooks';

export default function NewAquarium() {
  const router = useRouter();
  const create = useAction(
    (body: CreateAquariumRequest) => api<{ id: string }>('/me/aquariums', { method: 'POST', body }),
    [keys.aquariums],
  );
  return (
    <Screen>
      <AquariumForm
        submitLabel="Add aquarium"
        busy={create.busy}
        error={create.error}
        onSubmit={async (v) => {
          const r = await create.run(v);
          if (r) router.replace(`/aquarium/${r.value.id}`);
        }}
      />
    </Screen>
  );
}
