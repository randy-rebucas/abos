import {
  JOB_STATUSES,
  PHOTO_KINDS,
  SERVICE_KINDS,
  SERVICE_PHOTOS_MAX,
  WATER_PARAMETERS,
} from '@abos/contracts';
import * as ImagePicker from 'expo-image-picker';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { Badge, Button, Card, Choice, Empty, Muted, Notice, Row, Screen } from '../../../src/components/ui';
import { localJobState } from '../../../src/lib/outbox';
import { useSync } from '../../../src/lib/sync';
import { dateTimeIn, rangeText, startRecord } from '../../../src/lib/work';
import { colors } from '../../../src/theme';

type PhotoKind = keyof typeof PHOTO_KINDS;

/** Everything needed on site, from the pack on this device: works without a connection. */
export default function JobDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { pack, outbox, owner, addRecord, addPhoto } = useSync();
  const [photoKind, setPhotoKind] = useState<PhotoKind>('before');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const job = pack?.jobs.find((j) => j.id === id);
  if (!pack || !job || !owner)
    return (
      <Screen>
        <Empty title="Job not on this device">
          It may have been completed, cancelled or given to someone else. Pull down on the jobs list to
          download your jobs again.
        </Empty>
      </Screen>
    );

  const tz = pack.tenant.timeZone;
  const local = localJobState(outbox, owner, job.id);
  const started = local.started || job.status === 'in_progress';
  const photoCount =
    job.photos.length +
    outbox.filter(
      (i) => i.type === 'photo' && i.jobId === job.id && i.status !== 'rejected' && i.status !== 'done',
    ).length;

  function start() {
    addRecord(startRecord(job!.id, new Date().toISOString()));
  }

  async function takePhoto(fromCamera: boolean) {
    setError(null);
    if (photoCount >= SERVICE_PHOTOS_MAX) {
      setError(`A job keeps at most ${SERVICE_PHOTOS_MAX} photos.`);
      return;
    }
    setBusy(true);
    try {
      const perm = fromCamera
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        setError(
          fromCamera
            ? 'The app needs the camera to take job photos. Allow it in the phone settings.'
            : 'The app needs your photos to attach one. Allow it in the phone settings.',
        );
        return;
      }
      const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.8, exif: false };
      const res = fromCamera
        ? await ImagePicker.launchCameraAsync(opts)
        : await ImagePicker.launchImageLibraryAsync(opts);
      if (res.canceled || !res.assets[0]) return;
      const a = res.assets[0];
      const err = addPhoto({ jobId: job!.id, kind: photoKind, uri: a.uri, mimeType: a.mimeType });
      if (err) setError(err);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The photo could not be taken.');
    } finally {
      setBusy(false);
    }
  }

  const lastByParam = new Map(job.lastReadings.map((r) => [r.parameter, r]));
  const params = Array.from(
    new Set([...job.ranges.map((r) => r.parameter), ...job.lastReadings.map((r) => r.parameter)]),
  );

  return (
    <Screen>
      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>{job.title}</Text>
        <Muted>
          {job.number} · {SERVICE_KINDS[job.kind]} · {dateTimeIn(job.scheduledStart, tz)} (
          {job.durationMinutes} min)
        </Muted>
        <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
          <Badge
            text={
              local.completed
                ? local.waiting
                  ? 'Completed, not sent'
                  : 'Completed'
                : started
                  ? JOB_STATUSES.in_progress
                  : JOB_STATUSES[job.status]
            }
            tone={local.completed ? 'success' : started ? 'brand' : 'neutral'}
          />
          {local.conflict ? <Badge text="Sent to the office" tone="warn" /> : null}
          {local.rejected ? <Badge text="Needs attention (see Sync)" tone="danger" /> : null}
        </View>
      </View>

      {!local.completed ? (
        <Card>
          {!started ? (
            <Button title="Start job" onPress={start} />
          ) : (
            <Muted>
              Started {dateTimeIn(local.startedAt ?? job.startedAt ?? new Date().toISOString(), tz)}
            </Muted>
          )}
          <Button
            title="Complete job"
            variant={started ? 'primary' : 'secondary'}
            onPress={() => router.push(`/job/${job.id}/complete`)}
          />
        </Card>
      ) : (
        <Notice
          kind="success"
          text={
            local.waiting
              ? 'Completed on this device. It is sent when there is a connection.'
              : 'Completed and sent.'
          }
        />
      )}

      <Card title="Customer">
        <Row title={job.customer.name} subtitle={job.customer.code} />
        {job.customer.phone ? (
          <Row
            title={job.customer.phone}
            subtitle="Tap to call"
            onPress={() => void Linking.openURL(`tel:${job.customer.phone}`)}
          />
        ) : (
          <Muted>No phone number on record.</Muted>
        )}
        {job.address ? (
          <Row
            title={job.address}
            subtitle="Tap to open in maps"
            onPress={() => void Linking.openURL(`geo:0,0?q=${encodeURIComponent(job.address!)}`)}
          />
        ) : (
          <Muted>No address on record.</Muted>
        )}
      </Card>

      <Card title="Aquarium">
        {job.aquarium ? (
          <>
            <Row
              title={job.aquarium.name}
              subtitle={[
                job.aquarium.waterType,
                job.aquarium.volumeLiters ? `${job.aquarium.volumeLiters} L` : null,
                job.aquarium.profile?.name,
              ]
                .filter(Boolean)
                .join(' · ')}
            />
            {params.length === 0 ? (
              <Muted>No reference ranges or earlier readings for this aquarium.</Muted>
            ) : (
              params.map((p) => {
                const r = job.ranges.find((x) => x.parameter === p);
                const last = lastByParam.get(p);
                return (
                  <Row
                    key={p}
                    title={WATER_PARAMETERS[p].name}
                    subtitle={`Range: ${rangeText(p, r ? { min: r.min, max: r.max } : null)}${
                      last
                        ? `\nLast: ${last.value} ${WATER_PARAMETERS[p].unit} (${dateTimeIn(last.measuredAt, tz)})`
                        : ''
                    }`}
                  />
                );
              })
            )}
          </>
        ) : (
          <Muted>No aquarium on this job.</Muted>
        )}
      </Card>

      <Card title="Instructions">
        <Muted>{job.instructions ?? 'No instructions.'}</Muted>
        {job.technicians.length > 0 ? (
          <Muted>Team: {job.technicians.map((t) => (t.lead ? `${t.name} (lead)` : t.name)).join(', ')}</Muted>
        ) : null}
        {job.warehouse ? <Muted>Materials from: {job.warehouse.name}</Muted> : null}
      </Card>

      <Card title={`Photos (${photoCount} of ${SERVICE_PHOTOS_MAX})`}>
        <Choice label="Kind" options={PHOTO_KINDS} value={photoKind} onChange={setPhotoKind} />
        {error ? <Notice text={error} /> : null}
        <Button title="Take a photo" onPress={() => void takePhoto(true)} busy={busy} />
        <Button
          title="Choose from the phone"
          variant="secondary"
          onPress={() => void takePhoto(false)}
          busy={busy}
        />
        {local.photos > 0 ? (
          <Muted>
            Photos taken on this device are uploaded before the job is sent, so the report includes them.
          </Muted>
        ) : null}
      </Card>
    </Screen>
  );
}
