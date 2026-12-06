import {
  type AiPhoto,
  type AquariumSummary,
  type CustomerIdentification,
  IDENTIFY_MAX_PHOTOS,
} from '@abos/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as ImagePicker from 'expo-image-picker';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Image, Pressable, View } from 'react-native';
import { AiShopPicker, useAiShop } from '../../src/components/ai-shop';
import { Button, Card, Choice, Field, Muted, Notice, Screen } from '../../src/components/ui';
import { api } from '../../src/lib/api';
import { keys, useAction } from '../../src/lib/hooks';
import { colors, radius, space } from '../../src/theme';

type Picked = { uri: string; mimeType: string };
const NO_AQUARIUM = 'none';

/** Photos are sent one by one as the request body, then identified together. */
async function uploadPhoto(p: Picked): Promise<AiPhoto> {
  const data = await (await fetch(p.uri)).blob();
  return api<AiPhoto>('/me/identification-photos', {
    method: 'POST',
    file: { data, contentType: p.mimeType },
  });
}

function asPicked(r: ImagePicker.ImagePickerResult): Picked[] {
  if (r.canceled) return [];
  return r.assets.map((a) => ({
    uri: a.uri,
    // The picker re-encodes with `quality`, which gives JPEG; PNG and WebP are accepted too.
    mimeType: a.mimeType && /^image\/(jpeg|png|webp)$/.test(a.mimeType) ? a.mimeType : 'image/jpeg',
  }));
}

export default function Identify() {
  const params = useLocalSearchParams<{ linkId?: string; aquariumId?: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const ai = useAiShop(params.linkId);
  const [photos, setPhotos] = useState<Picked[]>([]);
  const [aquariumId, setAquariumId] = useState<string>(params.aquariumId || NO_AQUARIUM);
  const [notes, setNotes] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  const aquariums = useQuery({
    queryKey: keys.aquariums,
    queryFn: () => api<{ items: AquariumSummary[] }>('/me/aquariums'),
  });

  const room = IDENTIFY_MAX_PHOTOS - photos.length;
  async function take() {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return setLocal('Allow the camera in your phone settings to take a photo.');
    const r = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.8 });
    setLocal(null);
    setPhotos((p) => [...p, ...asPicked(r)].slice(0, IDENTIFY_MAX_PHOTOS));
  }
  async function choose() {
    const r = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 0.8,
      allowsMultipleSelection: true,
      selectionLimit: room,
    });
    setLocal(null);
    setPhotos((p) => [...p, ...asPicked(r)].slice(0, IDENTIFY_MAX_PHOTOS));
  }

  const identify = useAction(
    async (linkId: string) => {
      const uploaded: AiPhoto[] = [];
      for (const p of photos) uploaded.push(await uploadPhoto(p));
      const result = await api<CustomerIdentification>('/me/identifications', {
        method: 'POST',
        body: {
          linkId,
          photoIds: uploaded.map((u) => u.id),
          aquariumId: aquariumId === NO_AQUARIUM ? null : aquariumId,
          notes: notes.trim() || null,
        },
      });
      qc.setQueryData(keys.identification(result.id), result);
      return result;
    },
    [keys.identifications, keys.shops],
  );

  async function submit() {
    if (!ai.shopId) return;
    if (photos.length === 0) return setLocal('Add at least one photo.');
    setLocal(null);
    const r = await identify.run(ai.shopId);
    if (r) router.replace(`/ai/identification/${r.value.id}`);
  }

  const tanks = aquariums.data?.items ?? [];
  return (
    <Screen>
      <Card>
        <AiShopPicker ai={ai} />
      </Card>
      <Card title={`Photos (${photos.length} of ${IDENTIFY_MAX_PHOTOS})`}>
        <Muted>Clear side views of the whole animal, its fins and colours work best.</Muted>
        {photos.length > 0 ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
            {photos.map((p, i) => (
              <Pressable
                key={p.uri}
                accessibilityRole="button"
                accessibilityLabel={`Remove photo ${i + 1}`}
                onPress={() => setPhotos((all) => all.filter((x) => x.uri !== p.uri))}
              >
                <Image
                  source={{ uri: p.uri }}
                  style={{
                    width: 72,
                    height: 72,
                    borderRadius: radius,
                    borderWidth: 1,
                    borderColor: colors.line,
                  }}
                />
              </Pressable>
            ))}
          </View>
        ) : null}
        {photos.length > 0 ? <Muted>Tap a photo to remove it.</Muted> : null}
        <Button title="Take a photo" variant="secondary" disabled={room === 0} onPress={() => void take()} />
        <Button
          title="Choose photos"
          variant="secondary"
          disabled={room === 0}
          onPress={() => void choose()}
        />
      </Card>
      <Card>
        {tanks.length > 0 ? (
          <Choice
            label="Which aquarium is it in? (optional)"
            options={{ [NO_AQUARIUM]: 'Not saying', ...Object.fromEntries(tanks.map((t) => [t.id, t.name])) }}
            value={aquariumId}
            onChange={setAquariumId}
          />
        ) : null}
        <Field
          label="Notes (optional)"
          value={notes}
          onChangeText={setNotes}
          multiline
          maxLength={500}
          placeholder="Size, where you saw it, anything the photos do not show"
        />
        {local || identify.error ? <Notice text={(local ?? identify.error)!} /> : null}
        <Button
          title="Identify"
          busy={identify.busy}
          disabled={!ai.shopId || photos.length === 0}
          onPress={() => void submit()}
        />
        <Muted>Your photos are stripped of location and camera details and deleted after 90 days.</Muted>
      </Card>
    </Screen>
  );
}
