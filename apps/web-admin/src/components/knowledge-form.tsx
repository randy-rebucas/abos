'use client';

import {
  KNOWLEDGE_DOCUMENT_KINDS,
  KNOWLEDGE_DOCUMENT_MAX_CHARS,
  type KnowledgeDocument,
} from '@abos/contracts';
import { type FormEvent, useState } from 'react';
import { Alert, Button, Card, Field, Input, Select, Textarea } from './ui';

export interface KnowledgeDraft {
  title: string;
  kind: KnowledgeDocument['kind'];
  body: string;
  sourceNote: string;
}

export const toKnowledgeDraft = (d: KnowledgeDocument | null): KnowledgeDraft => ({
  title: d?.title ?? '',
  kind: d?.kind ?? 'procedure',
  body: d?.body ?? '',
  sourceNote: d?.sourceNote ?? '',
});

export const knowledgeBody = (d: KnowledgeDraft) => ({
  title: d.title.trim(),
  kind: d.kind,
  body: d.body.trim(),
  sourceNote: d.sourceNote.trim() || null,
});

/** A business document: plain text, split into searchable parts when saved. */
export function KnowledgeForm({
  initial,
  busy,
  error,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: KnowledgeDraft;
  busy: boolean;
  error: string | null;
  submitLabel: string;
  onSubmit: (d: KnowledgeDraft) => void;
  onCancel: () => void;
}) {
  const [d, setD] = useState(initial);
  const set = <K extends keyof KnowledgeDraft>(k: K, v: KnowledgeDraft[K]) => setD({ ...d, [k]: v });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit(d);
  };
  return (
    <Card>
      <form onSubmit={submit} className="space-y-4">
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-[1fr_220px]">
          <Field label="Title">
            <Input value={d.title} onChange={(e) => set('title', e.target.value)} maxLength={200} required />
          </Field>
          <Field label="Kind">
            <Select value={d.kind} onChange={(e) => set('kind', e.target.value as KnowledgeDraft['kind'])}>
              {Object.entries(KNOWLEDGE_DOCUMENT_KINDS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field
          label="Text"
          hint="Plain text. Separate sections with a blank line; each part is found on its own."
        >
          <Textarea
            value={d.body}
            onChange={(e) => set('body', e.target.value)}
            rows={16}
            maxLength={KNOWLEDGE_DOCUMENT_MAX_CHARS}
            required
          />
        </Field>
        <Field label="Source (optional)" hint="Who wrote it or where it came from.">
          <Input value={d.sourceNote} onChange={(e) => set('sourceNote', e.target.value)} maxLength={500} />
        </Field>
        <div className="flex gap-2">
          <Button type="submit" busy={busy}>
            {submitLabel}
          </Button>
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
