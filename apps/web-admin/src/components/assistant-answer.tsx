'use client';

import {
  AI_PHOTO_MAX_BYTES,
  AI_PHOTO_TYPES,
  type AiPhoto,
  type AssistantMessage,
  type AssistantSource,
  type CareAnswer,
  ESCALATION_LEVELS,
  type HealthAssessment,
  IDENTIFY_MAX_PHOTOS,
  POSSIBILITY_LIKELIHOODS,
} from '@abos/contracts';
import { Camera, X } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { aiErrorMessage } from '@/lib/ai';
import { upload } from '@/lib/api';
import { BusinessView, ConsultantView } from './assistant-plans';
import { Alert, Badge } from './ui';

/** Where a source's record lives in the app, if anywhere. */
function sourceHref(s: AssistantSource): string | null {
  if (!s.link) return null;
  switch (s.link.type) {
    case 'tank':
    case 'water':
      return `/tanks/${s.link.id}`;
    case 'batch':
      return `/livestock/batches/${s.link.id}`;
    case 'species':
      return `/species/${s.link.id}`;
    case 'observation':
      return '/care/observations';
    case 'listing':
      return `/livestock/listings/${s.link.id}`;
    case 'product':
    // Customer aquariums are cited only in customers' own app threads, never in staff threads.
    case 'aquarium':
      return null;
  }
}

/** A citation marker; it scrolls to the source in the list below the answer. */
function Cite({ ids, anchor }: { ids: string[]; anchor: string }) {
  return (
    <span className="ml-1 whitespace-nowrap">
      {ids.map((id) => (
        <a
          key={id}
          href={`#${anchor}-${id}`}
          className="mr-0.5 rounded bg-brand-50 px-1 font-mono text-[11px] text-brand-700 hover:underline"
        >
          {id}
        </a>
      ))}
    </span>
  );
}

function Notices({ notices }: { notices: string[] }) {
  if (notices.length === 0) return null;
  return (
    <ul className="space-y-1 text-xs text-ink-muted">
      {notices.map((n) => (
        <li key={n}>{n}</li>
      ))}
    </ul>
  );
}

function CareView({ a, anchor }: { a: CareAnswer; anchor: string }) {
  return (
    <div className="space-y-3">
      {a.statements.length > 0 && (
        <ul className="space-y-2 text-sm">
          {a.statements.map((s, i) => (
            <li key={i}>
              {s.text}
              <Cite ids={s.sources} anchor={anchor} />
            </li>
          ))}
        </ul>
      )}
      {a.missingKnowledge.length > 0 && (
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-ink-muted">
            Not in published knowledge
          </p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">
            {a.missingKnowledge.map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
        </div>
      )}
      <Notices notices={a.notices} />
    </div>
  );
}

const ESCALATION_TONE = { none: 'info', expert: 'info', urgent: 'error' } as const;

function HealthView({ a, anchor }: { a: HealthAssessment; anchor: string }) {
  const section = (title: string, items: { text: string; sources: string[] }[]) =>
    items.length === 0 ? null : (
      <div>
        <p className="text-xs font-medium uppercase tracking-wide text-ink-muted">{title}</p>
        <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
          {items.map((s, i) => (
            <li key={i}>
              {s.text}
              <Cite ids={s.sources} anchor={anchor} />
            </li>
          ))}
        </ul>
      </div>
    );
  return (
    <div className="space-y-4">
      <Alert kind={ESCALATION_TONE[a.escalation.level]}>
        <span className="font-medium">{ESCALATION_LEVELS[a.escalation.level]}.</span>
        {a.escalation.reasons.length > 0 && <span> {a.escalation.reasons.join(' ')}</span>}
      </Alert>
      {a.summary && <p className="text-sm">{a.summary}</p>}
      {section('What is visible', a.visibleSigns)}
      {section('Water and environment', a.environment)}
      {a.possibilities.length > 0 && (
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-ink-muted">
            Possibilities to check (not a diagnosis)
          </p>
          <ul className="mt-1 space-y-2 text-sm">
            {a.possibilities.map((p, i) => (
              <li key={i} className="rounded-md border border-line p-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{p.name}</span>
                  <Badge tone={p.likelihood === 'more_likely' ? 'warn' : 'neutral'}>
                    {POSSIBILITY_LIKELIHOODS[p.likelihood]}
                  </Badge>
                </div>
                <p className="mt-1 text-ink-muted">
                  {p.reasoning}
                  <Cite ids={p.sources} anchor={anchor} />
                </p>
              </li>
            ))}
          </ul>
        </div>
      )}
      {a.nextObservations.length > 0 && (
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-ink-muted">
            Next observations and tests
          </p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">
            {a.nextObservations.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </div>
      )}
      {a.missingInformation.length > 0 && (
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-ink-muted">Would help to know</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">
            {a.missingInformation.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </div>
      )}
      <Notices notices={a.notices} />
    </div>
  );
}

function Sources({
  sources,
  anchor,
  photos,
}: {
  sources: AssistantSource[];
  anchor: string;
  photos: AiPhoto[];
}) {
  const [open, setOpen] = useState(false);
  // Report results are shown as tables with the answer; the question is the person's own words.
  const shown = sources.filter((s) => s.kind !== 'question' && s.kind !== 'result');
  if (shown.length === 0) return null;
  return (
    <details
      className="mt-3 text-xs"
      open={open}
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
    >
      <summary className="cursor-pointer text-ink-muted hover:text-ink">Sources ({shown.length})</summary>
      <ol className="mt-2 space-y-2">
        {shown.map((s) => {
          const href = sourceHref(s);
          const photo = s.photoId ? photos.find((p) => p.id === s.photoId) : undefined;
          return (
            <li key={s.id} id={`${anchor}-${s.id}`} className="rounded-md border border-line p-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-brand-700">{s.id}</span>
                {href ? (
                  <Link href={href} className="font-medium text-brand-700 hover:underline">
                    {s.title}
                  </Link>
                ) : (
                  <span className="font-medium">{s.title}</span>
                )}
                {s.kind === 'knowledge' && (
                  <Badge tone={s.scope === 'global' ? 'brand' : 'neutral'}>
                    {s.scope === 'global'
                      ? `Published knowledge v${s.version}`
                      : `Your document v${s.version}`}
                  </Badge>
                )}
                {s.kind === 'record' && <Badge>Your records</Badge>}
                {s.kind === 'catalog' && <Badge>Your catalog</Badge>}
              </div>
              {photo?.url && (
                <img
                  src={photo.url}
                  alt={s.title}
                  className="mt-2 size-24 rounded-md border border-line object-cover"
                />
              )}
              {s.detail && <p className="mt-1 whitespace-pre-line text-ink-muted">{s.detail}</p>}
              {s.references.length > 0 && (
                <p className="mt-1 text-ink-muted">
                  References:{' '}
                  {s.references.map((r, i) => (
                    <span key={i}>
                      {i > 0 && '; '}
                      {r.url ? (
                        <a
                          href={r.url}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="text-brand-700 hover:underline"
                        >
                          {r.title}
                        </a>
                      ) : (
                        r.title
                      )}
                    </span>
                  ))}
                </p>
              )}
            </li>
          );
        })}
      </ol>
    </details>
  );
}

/** One answer with its notices, citations and sources. `photos` are the question's photos. */
export function AssistantAnswer({
  message,
  photos,
  conversationId,
}: {
  message: AssistantMessage;
  photos: AiPhoto[];
  conversationId: string;
}) {
  const anchor = `m-${message.id.slice(-8)}`;
  const cite = (ids: string[]) => <Cite ids={ids} anchor={anchor} />;
  const a = message.answer;
  if (!a) return null;
  return (
    <div>
      {a.kind === 'care' ? (
        <CareView a={a} anchor={anchor} />
      ) : a.kind === 'health' ? (
        <HealthView a={a} anchor={anchor} />
      ) : a.kind === 'consultant' ? (
        <ConsultantView plan={a} cite={cite} conversationId={conversationId} messageId={message.id} />
      ) : (
        <BusinessView a={a} cite={cite} anchor={anchor} />
      )}
      <Sources sources={message.sources} anchor={anchor} photos={photos} />
    </div>
  );
}

/** Up to four photos, each uploaded (and re-encoded without metadata) as soon as it is chosen. */
export function AssistantPhotos({
  photos,
  onChange,
  onError,
}: {
  photos: AiPhoto[];
  onChange: (photos: AiPhoto[]) => void;
  onError: (message: string | null) => void;
}) {
  const [uploading, setUploading] = useState(0);
  const full = photos.length + uploading >= IDENTIFY_MAX_PHOTOS;
  const add = async (files: File[]) => {
    onError(null);
    const room = IDENTIFY_MAX_PHOTOS - photos.length - uploading;
    if (files.length > room)
      onError(`Up to ${IDENTIFY_MAX_PHOTOS} photos per question; the extra photos were left out.`);
    const chosen = files.slice(0, Math.max(0, room));
    setUploading((n) => n + chosen.length);
    const added: AiPhoto[] = [];
    await Promise.all(
      chosen.map(async (file) => {
        try {
          if (!(AI_PHOTO_TYPES as readonly string[]).includes(file.type))
            throw new Error('Choose a JPEG, PNG or WebP photo.');
          if (file.size > AI_PHOTO_MAX_BYTES)
            throw new Error(`Photos can be at most ${AI_PHOTO_MAX_BYTES / 1024 / 1024} MB.`);
          added.push(await upload<AiPhoto>('/assistant-photos', file));
        } catch (e) {
          onError(aiErrorMessage(e));
        } finally {
          setUploading((n) => n - 1);
        }
      }),
    );
    onChange([...photos, ...added]);
  };
  return (
    <div className="flex flex-wrap gap-3">
      {photos.map((p, i) => (
        <figure key={p.id} className="relative">
          {p.url ? (
            <img
              src={p.url}
              alt={`Photo ${i + 1}`}
              className="size-20 rounded-md border border-line object-cover"
            />
          ) : (
            <div className="flex size-20 items-center justify-center rounded-md border border-line bg-canvas text-xs text-ink-muted">
              Photo {i + 1}
            </div>
          )}
          <button
            type="button"
            aria-label={`Remove photo ${i + 1}`}
            onClick={() => onChange(photos.filter((x) => x.id !== p.id))}
            className="absolute right-1 top-1 rounded-full bg-surface/90 p-1 text-ink-muted shadow hover:text-danger"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </figure>
      ))}
      {!full && (
        <label className="flex size-20 cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed border-line text-center text-xs text-ink-muted hover:bg-canvas">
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
              if (files.length > 0) void add(files);
            }}
          />
        </label>
      )}
    </div>
  );
}
