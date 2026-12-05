'use client';

import { SYMPTOMS, type Batch, type Observation, type Symptom } from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { api, errorMessage, failureMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { localToIso, SEVERITY_LABELS, type Severity } from '@/lib/care';
import { parseWhole } from '@/lib/livestock';
import { BatchPicker } from './batch-picker';
import { FormShell } from './customer-form';
import { Alert, Button, Card, Checkbox, Field, Input, Select, Textarea } from './ui';

/** A batch with its tanks and animals, for the observation and treatment forms. */
export function useBatch(id: string | null) {
  const tenantId = useAuth().tenant?.tenant.id;
  return useQuery({
    queryKey: ['livestock-batch', tenantId, id],
    queryFn: () => api<Batch>(`/livestock/batches/${id}`),
    enabled: !!id,
  });
}

/**
 * Record what a person sees on a batch: signs, how severe, how many animals. It is an observation
 * for the record, never a diagnosis, and ABOS draws no conclusion from it.
 */
export function ObservationForm({
  presetBatchId,
  onDone,
}: {
  presetBatchId?: string;
  onDone?: (o: Observation) => void;
}) {
  const qc = useQueryClient();
  const tenantId = useAuth().tenant?.tenant.id;
  const [batchId, setBatchId] = useState(presetBatchId ?? '');
  const batch = useBatch(batchId || null);
  const [tankId, setTankId] = useState('');
  const [itemId, setItemId] = useState('');
  const [symptoms, setSymptoms] = useState<Symptom[]>([]);
  const [severity, setSeverity] = useState<Severity>('mild');
  const [affected, setAffected] = useState('');
  const [observedAt, setObservedAt] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Observation | null>(null);

  const b = batch.data;
  const tanks = b?.tanks.filter((t) => t.tankId && t.onHand > 0) ?? [];
  const live = b?.items.filter((i) => i.status === 'alive') ?? [];

  const record = useMutation({
    mutationFn: () => {
      if (!batchId) throw new Error('Choose a batch.');
      if (symptoms.length === 0 && !notes.trim()) throw new Error('Choose a sign or write a note.');
      const count = parseWhole(affected, 'Animals affected');
      if (count !== null && count < 1)
        throw new Error('Animals affected: enter 1 or more, or leave it empty.');
      return api<Observation>('/health/observations', {
        method: 'POST',
        body: {
          batchId,
          tankId: tankId || undefined,
          itemId: itemId || undefined,
          observedAt: localToIso(observedAt),
          symptoms,
          severity,
          affectedCount: count,
          notes: notes.trim() || null,
        },
      });
    },
    onSuccess: (o) => {
      setResult(o);
      setSymptoms([]);
      setAffected('');
      setNotes('');
      setObservedAt('');
      setItemId('');
      void qc.invalidateQueries({ queryKey: ['observations', tenantId] });
      void qc.invalidateQueries({ queryKey: ['care-overview', tenantId] });
      onDone?.(o);
    },
    onError: (e) => setError(failureMessage(e)),
  });

  const toggle = (s: Symptom) =>
    setSymptoms(symptoms.includes(s) ? symptoms.filter((x) => x !== s) : [...symptoms, s]);

  return (
    <Card
      title="Record an observation"
      description="Write down what you see. This is a record of signs, not a diagnosis; ABOS does not suggest a cause or a treatment."
    >
      <FormShell
        onSubmit={() => {
          setError(null);
          setResult(null);
          record.mutate();
        }}
      >
        {error && <Alert>{error}</Alert>}
        {result && (
          <Alert kind="success">
            Observation {result.number} recorded on batch{' '}
            <Link href={`/livestock/batches/${result.batchId}`} className="font-medium underline">
              {result.batchNumber}
            </Link>
            .
          </Alert>
        )}
        <Field label="Batch">
          {presetBatchId ? (
            <p className="text-sm">
              {b ? (
                <>
                  <span className="font-mono text-xs font-medium">{b.number}</span> · {b.listingName} ·{' '}
                  {b.onHand} on hand
                </>
              ) : batch.isError ? (
                <span className="text-danger">{errorMessage(batch.error)}</span>
              ) : (
                'Loading…'
              )}
            </p>
          ) : (
            <BatchPicker
              value={batchId}
              onPick={(x) => {
                setBatchId(x?.id ?? '');
                setTankId('');
                setItemId('');
              }}
            />
          )}
        </Field>
        {batch.isError && !presetBatchId && <Alert>{errorMessage(batch.error)}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {tanks.length > 0 && (
            <Field label="Tank (optional)">
              <Select value={tankId} onChange={(e) => setTankId(e.target.value)}>
                <option value="">Not specific</option>
                {tanks.map((t) => (
                  <option key={t.tankId!} value={t.tankId!}>
                    {t.tankCode} ({t.onHand} on hand)
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {b?.individualTracking && (
            <Field label="Animal (optional)">
              <Select value={itemId} onChange={(e) => setItemId(e.target.value)}>
                <option value="">Not specific</option>
                {live
                  .filter((i) => !tankId || i.tankId === tankId)
                  .map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.tag}
                      {i.name ? ` · ${i.name}` : ''}
                    </option>
                  ))}
              </Select>
            </Field>
          )}
          <Field label="Severity">
            <Select value={severity} onChange={(e) => setSeverity(e.target.value as Severity)}>
              {Object.entries(SEVERITY_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Animals showing the signs" hint="Optional.">
            <Input value={affected} onChange={(e) => setAffected(e.target.value)} inputMode="numeric" />
          </Field>
          <Field label="Seen at" hint="Leave empty for now.">
            <Input type="datetime-local" value={observedAt} onChange={(e) => setObservedAt(e.target.value)} />
          </Field>
        </div>
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Signs seen</legend>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {(Object.keys(SYMPTOMS) as Symptom[]).map((s) => (
              <Checkbox
                key={s}
                label={SYMPTOMS[s]}
                checked={symptoms.includes(s)}
                onChange={() => toggle(s)}
              />
            ))}
          </div>
        </fieldset>
        <Field
          label="Notes"
          hint="What you see, water condition, behaviour. Required when no sign is ticked."
        >
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} rows={3} />
        </Field>
        <Button type="submit" busy={record.isPending}>
          Record observation
        </Button>
      </FormShell>
    </Card>
  );
}
