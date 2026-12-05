'use client';

import {
  AI_PHOTO_MAX_BYTES,
  AI_PHOTO_RETENTION_DAYS,
  AI_PHOTO_TYPES,
  type AiPhoto,
  IDENTIFY_MAX_PHOTOS,
  type Identification,
} from '@abos/contracts';
import { useMutation } from '@tanstack/react-query';
import { Camera, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Alert, Button, Card, Field, Input, PageHeader, Select, Textarea } from '@/components/ui';
import { aiErrorMessage } from '@/lib/ai';
import { api, upload } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useLivestockAccess, useTanks, WATER_TYPES } from '@/lib/livestock';

type WaterType = keyof typeof WATER_TYPES;

/**
 * Identify a fish from photos (spec §4.1). Each photo is uploaded as soon as it is chosen (the server
 * re-encodes it without metadata); the model only suggests candidates, and care facts come from
 * published knowledge only.
 */
export default function IdentifyPage() {
  const auth = useAuth();
  const router = useRouter();
  const access = useLivestockAccess();
  const tanks = useTanks();
  const [photos, setPhotos] = useState<AiPhoto[]>([]);
  const [uploading, setUploading] = useState(0);
  const [origin, setOrigin] = useState('');
  const [tankId, setTankId] = useState('');
  const [waterType, setWaterType] = useState<WaterType | ''>('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  const addFiles = async (files: File[]) => {
    setError(null);
    const room = IDENTIFY_MAX_PHOTOS - photos.length - uploading;
    if (files.length > room)
      setError(`Up to ${IDENTIFY_MAX_PHOTOS} photos per identification; the extra photos were left out.`);
    const chosen = files.slice(0, Math.max(0, room));
    setUploading((n) => n + chosen.length);
    await Promise.all(
      chosen.map(async (file) => {
        try {
          if (!(AI_PHOTO_TYPES as readonly string[]).includes(file.type))
            throw new Error('Choose a JPEG, PNG or WebP photo.');
          if (file.size > AI_PHOTO_MAX_BYTES)
            throw new Error(`Photos can be at most ${AI_PHOTO_MAX_BYTES / 1024 / 1024} MB.`);
          const p = await upload<AiPhoto>('/identification-photos', file);
          setPhotos((list) => [...list, p]);
        } catch (e) {
          setError(aiErrorMessage(e));
        } finally {
          setUploading((n) => n - 1);
        }
      }),
    );
  };

  const identify = useMutation({
    mutationFn: () =>
      api<Identification>('/species/identify', {
        method: 'POST',
        body: {
          photoIds: photos.map((p) => p.id),
          origin: origin.trim() || null,
          tankId: tankId || null,
          waterType: waterType || null,
          notes: notes.trim() || null,
        },
      }),
    onSuccess: (r) => router.push(`/ai/identifications/${r.id}`),
    onError: (e) => setError(aiErrorMessage(e)),
  });

  if (!auth.can('ai.identify'))
    return <Alert>Your role does not include identifying fish from photos.</Alert>;

  const full = photos.length + uploading >= IDENTIFY_MAX_PHOTOS;

  return (
    <>
      <PageHeader
        title="Identify fish"
        description="Suggests likely species from photos. It is an estimate, not a confirmed identification, and it never assesses health."
      />
      <div className="space-y-6">
        <Card
          title="Photos"
          description={`1 to ${IDENTIFY_MAX_PHOTOS} clear photos of the same animal, from the side, showing the whole body and fins. Photos are deleted after ${AI_PHOTO_RETENTION_DAYS} days.`}
        >
          <div className="flex flex-wrap gap-3">
            {photos.map((p, i) => (
              <figure key={p.id} className="relative">
                {p.url ? (
                  <img
                    src={p.url}
                    alt={`Uploaded photo ${i + 1}`}
                    className="size-28 rounded-md border border-line object-cover"
                  />
                ) : (
                  <div className="flex size-28 items-center justify-center rounded-md border border-line bg-canvas text-xs text-ink-muted">
                    Photo {i + 1}
                  </div>
                )}
                <button
                  type="button"
                  aria-label={`Remove photo ${i + 1}`}
                  onClick={() => setPhotos(photos.filter((x) => x.id !== p.id))}
                  className="absolute right-1 top-1 rounded-full bg-surface/90 p-1 text-ink-muted shadow hover:text-danger"
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              </figure>
            ))}
            {!full && (
              <label className="flex size-28 cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed border-line text-center text-xs text-ink-muted hover:bg-canvas">
                <Camera className="size-5" aria-hidden />
                {uploading > 0 ? 'Uploading…' : 'Add photo'}
                <input
                  type="file"
                  accept={AI_PHOTO_TYPES.join(',')}
                  capture="environment"
                  multiple
                  className="sr-only"
                  onChange={(e) => {
                    const files = [...(e.target.files ?? [])];
                    e.target.value = '';
                    if (files.length > 0) void addFiles(files);
                  }}
                />
              </label>
            )}
            {full && uploading > 0 && <p className="self-center text-sm text-ink-muted">Uploading…</p>}
          </div>
        </Card>

        <Card title="What you know" description="Optional. It helps to tell look-alike species apart.">
          <div className="grid gap-4 md:grid-cols-3">
            <Field label="Origin" hint="Country, river, collector or supplier, if known.">
              <Input value={origin} onChange={(e) => setOrigin(e.target.value)} maxLength={200} />
            </Field>
            {access.tanks && (
              <Field label="Tank" hint="Its water type is used when no water type is chosen.">
                <Select value={tankId} onChange={(e) => setTankId(e.target.value)}>
                  <option value="">No tank</option>
                  {tanks.data?.items.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.code} · {t.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Field label="Water type">
              <Select value={waterType} onChange={(e) => setWaterType(e.target.value as WaterType | '')}>
                <option value="">Not given</option>
                {(Object.keys(WATER_TYPES) as WaterType[]).map((w) => (
                  <option key={w} value={w}>
                    {WATER_TYPES[w]}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="mt-4">
            <Field label="Notes" hint="Anything else about the animal, such as its size or behaviour.">
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} />
            </Field>
          </div>
        </Card>

        {error && <Alert>{error}</Alert>}

        <div>
          <Button
            busy={identify.isPending}
            disabled={photos.length === 0 || uploading > 0}
            onClick={() => {
              setError(null);
              identify.mutate();
            }}
          >
            Identify
          </Button>
          <p className="mt-2 text-xs text-ink-muted">Uses AI credits from this month’s allowance.</p>
        </div>
      </div>
    </>
  );
}
