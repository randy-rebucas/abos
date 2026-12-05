'use client';

import {
  AI_PHOTO_RETENTION_DAYS,
  IDENTIFICATION_STATUSES,
  type Identification,
  type IdentificationCandidate,
  type LivestockPhoto,
  SPECIES_FACTS,
  type Species,
  type SpeciesFact,
  factsWithValues,
} from '@abos/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ImageOff, ThumbsDown, ThumbsUp } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { BatchPicker } from '@/components/batch-picker';
import { factValue } from '@/components/species-facts';
import {
  Alert,
  BackLink,
  Badge,
  Button,
  Card,
  Facts,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  Textarea,
} from '@/components/ui';
import { aiErrorMessage, CONFIDENCE_BANDS, IDENTIFICATION_TONES } from '@/lib/ai';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate, formatDateTime, humanize } from '@/lib/format';
import { useLivestockAccess, WATER_TYPES } from '@/lib/livestock';

/** The facts shown on a candidate, when published. */
const CARD_FACTS: SpeciesFact[] = [
  'water_type',
  'temperature',
  'ph',
  'hardness',
  'salinity',
  'temperament',
  'diet',
  'adult_size',
  'min_tank',
  'care_level',
  'group_size',
  'reef_safe',
];

export default function IdentificationPage() {
  const { id } = useParams<{ id: string }>();
  const tenantId = useAuth().tenant?.tenant.id;
  const doc = useQuery({
    queryKey: ['identification', tenantId, id],
    queryFn: () => api<Identification>(`/identifications/${id}`),
  });
  if (doc.isLoading) return <Loading />;
  if (doc.isError || !doc.data) return <Alert>{errorMessage(doc.error)}</Alert>;
  const r = doc.data;
  const photoLabel = (i: number) =>
    r.candidates[0] ? `Photo ${i + 1} of ${r.candidates[0].scientificName}` : `Uploaded photo ${i + 1}`;

  return (
    <>
      <BackLink href="/ai/identifications">Identifications</BackLink>
      <PageHeader
        title={IDENTIFICATION_STATUSES[r.status]}
        description={`Identified ${formatDateTime(r.createdAt)}${r.userName ? ` by ${r.userName}` : ''}`}
        actions={<Badge tone={IDENTIFICATION_TONES[r.status]}>{IDENTIFICATION_STATUSES[r.status]}</Badge>}
      />
      <div className="space-y-6">
        <Alert kind={r.status === 'likely' ? 'success' : 'info'}>
          {r.status === 'likely'
            ? 'One species stands out in these photos. Check it against the animal before relying on it.'
            : r.status === 'uncertain'
              ? 'More than one species fits these photos. Compare the candidates and how to tell them apart.'
              : 'No species could be identified from these photos.'}
        </Alert>

        <Card>
          <Facts
            items={[
              ['Seen in the photos', humanize(r.subject)],
              ['Photo quality', humanize(r.imageQuality)],
              ['Origin', r.origin ?? '—'],
              ['Tank', r.tank ? `${r.tank.code} · ${r.tank.name}` : '—'],
              ['Water type', r.waterType ? WATER_TYPES[r.waterType] : '—'],
              ['Model', r.model],
            ]}
          />
          {r.notes && <p className="mt-4 whitespace-pre-line text-sm text-ink-muted">{r.notes}</p>}
        </Card>

        <Card
          title="Photos"
          description={`Photos are deleted after ${AI_PHOTO_RETENTION_DAYS} days; this result stays.`}
        >
          <div className="flex flex-wrap gap-3">
            {r.photos.map((p, i) => (
              <figure key={p.id} className="space-y-1">
                {p.deleted || !p.url ? (
                  <div className="flex size-32 flex-col items-center justify-center gap-1 rounded-md border border-dashed border-line bg-canvas text-xs text-ink-muted">
                    <ImageOff className="size-5" aria-hidden />
                    {p.deleted ? 'Photo deleted' : 'Not available'}
                  </div>
                ) : (
                  <img
                    src={p.url}
                    alt={photoLabel(i)}
                    className="size-32 rounded-md border border-line object-cover"
                  />
                )}
                {!p.deleted && (
                  <figcaption className="text-xs text-ink-muted">
                    Kept until {formatDate(p.expiresAt)}
                  </figcaption>
                )}
              </figure>
            ))}
          </div>
        </Card>

        {r.candidates.length > 0 && (
          <section aria-labelledby="candidates" className="space-y-4">
            <h2 id="candidates" className="text-lg font-semibold">
              {r.candidates.length === 1 ? 'Candidate' : 'Candidates, most likely first'}
            </h2>
            {r.candidates.map((c) => (
              <CandidateCard key={c.rank} candidate={c} />
            ))}
          </section>
        )}

        <Card title="Limitations">
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {r.limitations.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
          {r.calibrationAdjusted && (
            <p className="mt-3 text-xs text-ink-muted">
              The model’s confidences added up to more than 100% and were scaled down.
            </p>
          )}
        </Card>

        <FeedbackCard identification={r} />

        <KeepPhotoCard identification={r} />
      </div>
    </>
  );
}

function CandidateCard({ candidate: c }: { candidate: IdentificationCandidate }) {
  const auth = useAuth();
  const access = useLivestockAccess();
  const pct = Math.round(c.confidence * 100);
  const canCheck = auth.has('livestock.basic') && access.read;
  return (
    <section className="rounded-lg border border-line bg-surface p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-wide text-ink-muted">Candidate {c.rank}</p>
          <h3 className="text-lg font-semibold italic">{c.scientificName}</h3>
          {c.commonNames.length > 0 && <p className="text-sm text-ink-muted">{c.commonNames.join(', ')}</p>}
        </div>
        <div className="w-48">
          <div className="flex items-center justify-between text-sm">
            <span className="font-medium">{pct}%</span>
            <Badge
              tone={
                c.confidenceBand === 'high' ? 'success' : c.confidenceBand === 'medium' ? 'brand' : 'warn'
              }
            >
              {CONFIDENCE_BANDS[c.confidenceBand]} confidence
            </Badge>
          </div>
          <div className="mt-1 h-2 overflow-hidden rounded-full bg-canvas" aria-hidden>
            <div className="h-full rounded-full bg-brand-600" style={{ width: `${pct}%` }} />
          </div>
        </div>
      </div>

      {c.warnings.length > 0 && (
        <div className="mt-4 space-y-2">
          {c.warnings.map((w, i) => (
            <Alert key={i}>{w}</Alert>
          ))}
        </div>
      )}

      {c.visibleFeatures.length > 0 && (
        <div className="mt-4">
          <h4 className="text-sm font-medium">What in the photos fits</h4>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">
            {c.visibleFeatures.map((f, i) => (
              <li key={i}>{f}</li>
            ))}
          </ul>
        </div>
      )}

      {c.lookAlikes.length > 0 && (
        <div className="mt-4">
          <h4 className="text-sm font-medium">Look-alikes and how to tell</h4>
          <ul className="mt-1 space-y-1.5 text-sm">
            {c.lookAlikes.map((l, i) => (
              <li key={i}>
                {l.speciesId ? (
                  <Link href={`/species/${l.speciesId}`} className="italic text-brand-700 hover:underline">
                    {l.scientificName}
                  </Link>
                ) : (
                  <span className="italic">{l.scientificName}</span>
                )}
                {l.commonName && <span className="text-ink-muted"> ({l.commonName})</span>}: {l.howToTell}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-4 border-t border-line pt-4">
        {c.knowledge ? (
          <Knowledge species={c.knowledge} canCheck={canCheck} />
        ) : (
          <p className="text-sm text-ink-muted">
            No published knowledge for this species yet. Care facts are not shown.
          </p>
        )}
      </div>
    </section>
  );
}

function Knowledge({ species: s, canCheck }: { species: Species; canCheck: boolean }) {
  const known = new Set(factsWithValues(s));
  const facts = CARD_FACTS.filter((f) => known.has(f));
  // Each source once, with the facts it supports.
  const sources = new Map<string, { title: string; url: string | null; facts: SpeciesFact[] }>();
  for (const c of s.citations) {
    if (!facts.includes(c.fact)) continue;
    const key = `${c.sourceTitle}|${c.sourceUrl ?? ''}`;
    const entry = sources.get(key) ?? { title: c.sourceTitle, url: c.sourceUrl, facts: [] };
    if (!entry.facts.includes(c.fact)) entry.facts.push(c.fact);
    sources.set(key, entry);
  }
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-medium">Published knowledge, version {s.version}</h4>
        {canCheck && (
          <Link
            href={`/livestock/compatibility?species=${s.id}`}
            className="text-sm font-medium text-brand-700 hover:underline"
          >
            Check compatibility
          </Link>
        )}
      </div>
      {facts.length === 0 ? (
        <p className="mt-1 text-sm text-ink-muted">No care facts are published for this species yet.</p>
      ) : (
        <dl className="mt-2 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {facts.map((f) => (
            <div key={f}>
              <dt className="text-xs uppercase tracking-wide text-ink-muted">{SPECIES_FACTS[f]}</dt>
              <dd>{factValue(s, f)}</dd>
            </div>
          ))}
        </dl>
      )}
      {sources.size > 0 && (
        <div className="mt-3 text-xs text-ink-muted">
          <span className="font-medium">Sources: </span>
          <ul className="mt-0.5 space-y-0.5">
            {[...sources.values()].map((src, i) => (
              <li key={i}>
                {src.url ? (
                  <a
                    href={src.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="text-brand-700 hover:underline"
                  >
                    {src.title}
                  </a>
                ) : (
                  src.title
                )}{' '}
                ({src.facts.map((f) => SPECIES_FACTS[f].toLowerCase()).join(', ')})
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function FeedbackCard({ identification: r }: { identification: Identification }) {
  const tenantId = useAuth().tenant?.tenant.id;
  const qc = useQueryClient();
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: (rating: 'helpful' | 'not_helpful') =>
      api(`/ai/requests/${r.aiRequestId}/feedback`, {
        method: 'POST',
        body: { rating, comment: comment.trim() || null },
      }),
    onSuccess: () => {
      setError(null);
      void qc.invalidateQueries({ queryKey: ['identification', tenantId, r.id] });
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const done = r.feedback !== null;
  return (
    <Card title="Was this helpful?" description="Your rating helps to check the quality of AI answers.">
      {done ? (
        <p className="text-sm">
          You rated this answer {r.feedback === 'helpful' ? 'helpful' : 'not helpful'}. Thank you.
        </p>
      ) : (
        <div className="space-y-3">
          <Field label="Comment (optional)">
            <Textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              maxLength={2000}
              rows={2}
            />
          </Field>
          <div className="flex gap-2">
            <Button variant="secondary" busy={send.isPending} onClick={() => send.mutate('helpful')}>
              <ThumbsUp className="size-4" aria-hidden /> Helpful
            </Button>
            <Button variant="secondary" busy={send.isPending} onClick={() => send.mutate('not_helpful')}>
              <ThumbsDown className="size-4" aria-hidden /> Not helpful
            </Button>
          </div>
          {error && <Alert>{error}</Alert>}
        </div>
      )}
    </Card>
  );
}

function KeepPhotoCard({ identification: r }: { identification: Identification }) {
  const auth = useAuth();
  const access = useLivestockAccess();
  const qc = useQueryClient();
  const tenantId = auth.tenant?.tenant.id;
  const available = r.photos.map((p, i) => ({ ...p, n: i + 1 })).filter((p) => !p.deleted && p.url);
  const [photoId, setPhotoId] = useState('');
  const [batchId, setBatchId] = useState('');
  const [caption, setCaption] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [kept, setKept] = useState<{ batchId: string; number: string } | null>(null);
  const [batchNumber, setBatchNumber] = useState('');
  const keep = useMutation({
    mutationFn: () => {
      const chosen = photoId || available[0]?.id;
      if (!chosen) throw new Error('Choose a photo.');
      if (!batchId) throw new Error('Choose a batch.');
      return api<LivestockPhoto>(`/livestock/batches/${batchId}/photos/from-identification`, {
        method: 'POST',
        body: { photoId: chosen, caption: caption.trim() || null },
      });
    },
    onSuccess: (p) => {
      setError(null);
      setKept({ batchId: p.batchId, number: batchNumber });
      setCaption('');
      void qc.invalidateQueries({ queryKey: ['livestock-photos', tenantId, p.batchId] });
    },
    onError: (e) => setError(aiErrorMessage(e)),
  });
  if (!auth.has('livestock.basic') || !access.manage || available.length === 0) return null;
  return (
    <Card
      title="Keep a photo in a batch"
      description="Adds a copy to the batch's photo history. That copy is not deleted with the identification's photos."
    >
      <div className="grid gap-4 md:grid-cols-3">
        <Field label="Photo">
          <Select value={photoId || available[0]!.id} onChange={(e) => setPhotoId(e.target.value)}>
            {available.map((p) => (
              <option key={p.id} value={p.id}>
                Photo {p.n}
              </option>
            ))}
          </Select>
        </Field>
        <div className="space-y-1.5 md:col-span-2">
          <span className="text-sm font-medium">Batch</span>
          <BatchPicker
            value={batchId}
            onPick={(b) => {
              setBatchId(b?.id ?? '');
              setBatchNumber(b?.number ?? '');
            }}
          />
        </div>
      </div>
      <div className="mt-4">
        <Field label="Caption (optional)">
          <Input value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={200} />
        </Field>
      </div>
      <div className="mt-4 space-y-3">
        <Button busy={keep.isPending} disabled={!batchId} onClick={() => keep.mutate()}>
          Keep photo
        </Button>
        {error && <Alert>{error}</Alert>}
        {kept && (
          <Alert kind="success">
            Photo kept in{' '}
            <Link href={`/livestock/batches/${kept.batchId}`} className="font-medium underline">
              batch {kept.number || 'history'}
            </Link>
            .
          </Alert>
        )}
      </div>
    </Card>
  );
}
