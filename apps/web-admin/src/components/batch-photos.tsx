'use client';

import {
  AI_PHOTO_MAX_BYTES,
  AI_PHOTO_TYPES,
  LIVESTOCK_PHOTOS_MAX,
  type LivestockPhoto,
} from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ImageOff, ImagePlus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { aiErrorMessage } from '@/lib/ai';
import { api, errorMessage, upload } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Loading } from './ui';

/** A batch's photo history (spec §3.3): uploads, and photos kept from identifications. */
export function BatchPhotos({
  batchId,
  label,
  canManage,
}: {
  batchId: string;
  label: string;
  canManage: boolean;
}) {
  const tenantId = useAuth().tenant?.tenant.id;
  const qc = useQueryClient();
  const key = ['livestock-photos', tenantId, batchId];
  const list = useQuery({
    queryKey: key,
    queryFn: () => api<{ items: LivestockPhoto[] }>(`/livestock/batches/${batchId}/photos`),
  });
  const [caption, setCaption] = useState('');
  const [error, setError] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: (file: File) => {
      if (!(AI_PHOTO_TYPES as readonly string[]).includes(file.type))
        throw new Error('Choose a JPEG, PNG or WebP photo.');
      if (file.size > AI_PHOTO_MAX_BYTES)
        throw new Error(`Photos can be at most ${AI_PHOTO_MAX_BYTES / 1024 / 1024} MB.`);
      return upload<LivestockPhoto>(`/livestock/batches/${batchId}/photos`, file, {
        query: { caption: caption.trim() || undefined },
      });
    },
    onSuccess: () => {
      setError(null);
      setCaption('');
      void qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => setError(aiErrorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/livestock-photos/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setError(null);
      void qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const items = list.data?.items ?? [];

  return (
    <Card title="Photos" description="The batch's photo history.">
      {list.isLoading ? (
        <Loading />
      ) : list.isError ? (
        <Alert>{errorMessage(list.error)}</Alert>
      ) : (
        <div className="space-y-4">
          {items.length === 0 ? (
            <EmptyState title="No photos yet" />
          ) : (
            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {items.map((p, i) => (
                <li key={p.id} className="space-y-1.5">
                  {p.url ? (
                    <img
                      src={p.url}
                      alt={p.caption ?? `${label}, photo ${i + 1}`}
                      className="aspect-square w-full rounded-md border border-line object-cover"
                    />
                  ) : (
                    <div className="flex aspect-square w-full items-center justify-center rounded-md border border-dashed border-line bg-canvas text-ink-muted">
                      <ImageOff className="size-5" aria-label="Photo not available" />
                    </div>
                  )}
                  {p.caption && <p className="text-sm">{p.caption}</p>}
                  <p className="text-xs text-ink-muted">
                    {formatDateTime(p.createdAt)}
                    {p.createdByName && ` · ${p.createdByName}`}
                  </p>
                  <div className="flex items-center justify-between gap-2">
                    {p.source === 'identification' && p.identificationId ? (
                      <Link href={`/ai/identifications/${p.identificationId}`}>
                        <Badge tone="brand">from identification</Badge>
                      </Link>
                    ) : p.source === 'identification' ? (
                      <Badge tone="brand">from identification</Badge>
                    ) : (
                      <span />
                    )}
                    {canManage && (
                      <Button
                        variant="ghost"
                        aria-label={`Delete photo ${i + 1}`}
                        disabled={remove.isPending}
                        onClick={() => {
                          if (window.confirm('Delete this photo?')) remove.mutate(p.id);
                        }}
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {canManage && items.length < LIVESTOCK_PHOTOS_MAX && (
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-72">
                <Field label="Caption (optional)">
                  <Input value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={200} />
                </Field>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-line bg-surface px-3.5 py-2 text-sm font-medium hover:bg-canvas">
                <ImagePlus className="size-4" aria-hidden />
                {add.isPending ? 'Uploading…' : 'Add photo'}
                <input
                  type="file"
                  accept={AI_PHOTO_TYPES.join(',')}
                  className="sr-only"
                  disabled={add.isPending}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) add.mutate(f);
                  }}
                />
              </label>
            </div>
          )}
          {error && <Alert>{error}</Alert>}
        </div>
      )}
    </Card>
  );
}
