import { Body, Controller, Get, Inject, Injectable, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { AiError } from '@abos/ai-sdk';
import {
  createKnowledgeDocumentRequest,
  type KnowledgeDocument,
  knowledgeDocumentQuery,
  type KnowledgeSearchHit,
  knowledgeSearchQuery,
  SPECIES_FACTS,
  SPECIES_GROUPS,
  type SpeciesFact,
  updateKnowledgeDocumentRequest,
  uuid,
} from '@abos/contracts';
import { appendAudit, emitEvent, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import { AiRunner } from '../ai/runner.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { type TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import type { SpeciesSnapshot } from './species.js';

/**
 * Knowledge documents and retrieval (Milestone 8a; ai-and-safety §4). Global documents are built
 * from published species knowledge, one per species, with the sources of its facts; businesses add
 * their own care sheets and policies, which only their own searches see. Documents are cut into
 * chunks that are searched by words (PostgreSQL full text) and, once the worker has embedded
 * them, by meaning (Voyage embeddings in pgvector). Both searches filter to global knowledge plus
 * the caller's tenant, in the query and again in RLS (rule 5).
 */

/** Target size of a chunk in characters; paragraphs are kept whole when they fit. */
const CHUNK_CHARS = 1200;

/** Splits text into chunks of whole paragraphs (or sentences, for very long paragraphs). */
export function chunkText(body: string, size = CHUNK_CHARS): string[] {
  const paragraphs = body
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const pieces: string[] = [];
  for (const p of paragraphs) {
    if (p.length <= size) {
      pieces.push(p);
      continue;
    }
    let cur = '';
    for (const s of p.split(/(?<=[.!?])\s+/)) {
      for (let i = 0; i < s.length; i += size) {
        const part = s.slice(i, i + size);
        if (cur && cur.length + 1 + part.length > size) {
          pieces.push(cur);
          cur = part;
        } else cur = cur ? `${cur} ${part}` : part;
      }
    }
    if (cur) pieces.push(cur);
  }
  const chunks: string[] = [];
  let cur = '';
  for (const p of pieces) {
    if (cur && cur.length + 2 + p.length > size) {
      chunks.push(cur);
      cur = p;
    } else cur = cur ? `${cur}\n\n${p}` : p;
  }
  if (cur) chunks.push(cur);
  return chunks;
}

/** Replaces a document's chunks with those of its current text. */
async function writeChunks(
  tx: Tx,
  doc: { id: string; tenantId: string | null; version: number; title: string; body: string },
): Promise<number> {
  await tx.execute(sql`delete from knowledge_chunks where document_id = ${doc.id}::uuid`);
  // The title leads the first chunk so a search for it finds the document.
  const chunks = chunkText(`${doc.title}\n\n${doc.body}`);
  for (const [i, content] of chunks.entries()) {
    await tx.execute(sql`
      insert into knowledge_chunks (tenant_id, document_id, document_version, seq, content)
      values (${doc.tenantId}::uuid, ${doc.id}::uuid, ${doc.version}, ${i + 1}, ${content})`);
  }
  return chunks.length;
}

const range = (r: { min: number; max: number } | null, unit: string) =>
  r ? `${r.min}–${r.max}${unit}` : null;

/**
 * The text of a species' global document: its published facts, in words, and the facts nobody has
 * published, named as missing so retrieval never suggests they are known.
 */
export function speciesDocumentText(s: SpeciesSnapshot): {
  title: string;
  body: string;
  sources: { title: string; url: string | null }[];
} {
  const f = s.fields;
  const common = f.commonNames.length ? ` (${f.commonNames.join(', ')})` : '';
  const title = `${f.scientificName}${common}`;
  const facts: [SpeciesFact, string | null][] = [
    [
      'taxonomy',
      [f.order && `order ${f.order}`, f.family && `family ${f.family}`].filter(Boolean).join(', ') || null,
    ],
    ['water_type', f.waterType],
    ['temperature', range(f.temperature, ' °C')],
    ['ph', range(f.ph, '')],
    ['hardness', range(f.hardness, ' dGH')],
    ['salinity', range(f.salinity, ' specific gravity')],
    ['diet', [f.diet, f.dietNotes].filter(Boolean).join('. ') || null],
    ['temperament', f.temperament?.replace('_', '-') ?? null],
    ['adult_size', f.adultSizeCm === null ? null : `${f.adultSizeCm} cm`],
    ['min_tank', f.minTankLiters === null ? null : `${f.minTankLiters} litres`],
    ['care_level', f.careLevel],
    ['group_size', f.minGroupSize === null ? null : `at least ${f.minGroupSize}`],
    ['reef_safe', f.reefSafe === null ? null : f.reefSafe ? 'yes' : 'no'],
    ['compatibility', f.compatibilityNotes],
    [
      'legal',
      [f.legalNotes, f.citesAppendix && `CITES Appendix ${f.citesAppendix}`].filter(Boolean).join('. ') ||
        null,
    ],
  ];
  const lines = [`Species group: ${SPECIES_GROUPS[f.group]}.`];
  const missing: string[] = [];
  for (const [fact, value] of facts) {
    if (value === null) missing.push(SPECIES_FACTS[fact].toLowerCase());
    else lines.push(`${SPECIES_FACTS[fact]}: ${value}.`);
  }
  if (missing.length) lines.push(`Not published for this species: ${missing.join('; ')}.`);
  const seen = new Map<string, { title: string; url: string | null }>();
  for (const c of s.citations) seen.set(c.sourceId, { title: c.sourceTitle, url: c.sourceUrl });
  if (seen.size) lines.push(`Sources: ${[...seen.values()].map((x) => x.title).join('; ')}.`);
  return { title, body: lines.join('\n\n'), sources: [...seen.values()] };
}

/**
 * Rebuilds the global document of a species from a published version (platform knowledge publish,
 * and the control plane's reindex). Runs in the platform transaction.
 */
export async function refreshSpeciesDocument(
  tx: Tx,
  userId: string,
  speciesId: string,
  snapshot: SpeciesSnapshot,
): Promise<number> {
  const d = speciesDocumentText(snapshot);
  const rows = await tx.execute<{ id: string; version: number }>(sql`
    insert into knowledge_documents (tenant_id, source_type, source_id, title, kind, body, sources, created_by, updated_by)
    values (null, 'species', ${speciesId}::uuid, ${d.title}, 'species', ${d.body}, ${JSON.stringify(d.sources)}::jsonb,
            ${userId}::uuid, ${userId}::uuid)
    on conflict (source_type, source_id) where source_id is not null do update
      set title = excluded.title, body = excluded.body, sources = excluded.sources, status = 'active',
          version = knowledge_documents.version + 1, updated_by = excluded.updated_by
    returning id, version`);
  const doc = rows[0]!;
  const n = await writeChunks(tx, {
    id: doc.id,
    tenantId: null,
    version: doc.version,
    title: d.title,
    body: d.body,
  });
  await emitEvent(tx, null, 'knowledge.document_changed', {
    documentId: doc.id,
    version: doc.version,
    scope: 'global',
  });
  return n;
}

const DOCS = { feature: 'ai.documents' } as const;
const READ = ['knowledge.documents.read', 'knowledge.documents.manage'] as const;

type DocRow = {
  id: string;
  title: string;
  kind: KnowledgeDocument['kind'];
  status: KnowledgeDocument['status'];
  version: number;
  body: string;
  source_note: string | null;
  chunks: number;
  embedded: number;
  created_at: string;
  updated_at: string;
  updated_by_name: string | null;
};

@Injectable()
export class KnowledgeDocumentsService {
  constructor(
    @Inject(TenantScope) private readonly scope: TenantScope,
    @Inject(AiRunner) private readonly ai: AiRunner,
  ) {}

  list(req: AppRequest, q: z.infer<typeof knowledgeDocumentQuery>) {
    return this.scope.run(
      req,
      READ,
      async (tx, ctx) => {
        if (q.cursor !== undefined && !uuid.safeParse(q.cursor).success)
          throw new AppError('validation_failed', 'Invalid cursor.');
        const term = q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
        const rows = await this.load(
          tx,
          ctx,
          sql`${q.status ? sql`and d.status = ${q.status}` : sql``}
              ${term ? sql`and d.title ilike ${term}` : sql``}
              ${q.cursor ? sql`and d.id < ${q.cursor}::uuid` : sql``}`,
          q.limit + 1,
        );
        const page = rows
          .slice(0, q.limit)
          .map(({ body: _b, sourceNote: _s, createdAt: _c, ...rest }) => rest);
        return { items: page, nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null };
      },
      DOCS,
    );
  }

  get(req: AppRequest, id: string): Promise<KnowledgeDocument> {
    return this.scope.run(
      req,
      READ,
      async (tx, ctx) => {
        const d = (await this.load(tx, ctx, sql`and d.id = ${id}::uuid`, 1))[0];
        if (!d) throw new AppError('not_found');
        return d;
      },
      DOCS,
    );
  }

  create(req: AppRequest, input: z.infer<typeof createKnowledgeDocumentRequest>): Promise<KnowledgeDocument> {
    return this.scope.run(
      req,
      'knowledge.documents.manage',
      async (tx, ctx) => {
        const rows = await tx.execute<{ id: string }>(sql`
          insert into knowledge_documents (tenant_id, source_type, title, kind, body, source_note, created_by, updated_by)
          values (${ctx.tenantId}::uuid, 'tenant_document', ${input.title}, ${input.kind}, ${input.body},
                  ${input.sourceNote}, ${ctx.userId}::uuid, ${ctx.userId}::uuid)
          returning id`);
        const id = rows[0]!.id;
        const chunks = await writeChunks(tx, { id, tenantId: ctx.tenantId, version: 1, ...input });
        await this.audit(tx, ctx, 'knowledge.document_created', id, { title: input.title, chunks });
        await emitEvent(tx, ctx.tenantId, 'knowledge.document_changed', {
          documentId: id,
          version: 1,
          scope: 'business',
        });
        return (await this.load(tx, ctx, sql`and d.id = ${id}::uuid`, 1))[0]!;
      },
      DOCS,
    );
  }

  update(
    req: AppRequest,
    id: string,
    input: z.infer<typeof updateKnowledgeDocumentRequest>,
  ): Promise<KnowledgeDocument> {
    return this.scope.run(
      req,
      'knowledge.documents.manage',
      async (tx, ctx) => {
        const cur = (
          await tx.execute<{ title: string; body: string; version: number }>(sql`
            select title, body, version from knowledge_documents
            where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid for update`)
        )[0];
        if (!cur) throw new AppError('not_found');
        const title = input.title ?? cur.title;
        const body = input.body ?? cur.body;
        const textChanged = title !== cur.title || body !== cur.body;
        const version = textChanged ? cur.version + 1 : cur.version;
        await tx.execute(sql`
          update knowledge_documents set
            title = ${title}, body = ${body}, version = ${version},
            kind = coalesce(${input.kind ?? null}, kind),
            source_note = ${input.sourceNote === undefined ? sql`source_note` : sql`${input.sourceNote}`},
            status = coalesce(${input.status ?? null}, status),
            updated_by = ${ctx.userId}::uuid
          where id = ${id}::uuid`);
        if (textChanged) {
          await writeChunks(tx, { id, tenantId: ctx.tenantId, version, title, body });
          await emitEvent(tx, ctx.tenantId, 'knowledge.document_changed', {
            documentId: id,
            version,
            scope: 'business',
          });
        }
        await this.audit(tx, ctx, 'knowledge.document_updated', id, { fields: Object.keys(input), version });
        return (await this.load(tx, ctx, sql`and d.id = ${id}::uuid`, 1))[0]!;
      },
      DOCS,
    );
  }

  /**
   * Hybrid search over global knowledge and the business's documents. Meaning search runs when
   * an embedding provider is configured and the business may spend AI credits on it; otherwise the
   * search is by words only, and the result says why.
   */
  async search(req: AppRequest, q: z.infer<typeof knowledgeSearchQuery>) {
    const pre = await this.scope.run(
      req,
      READ,
      async (tx, ctx) => {
        if (ctx.access === 'support')
          return { ok: false, note: 'Meaning search is not used during support access.' };
        try {
          await this.ai.clearIn(tx, ctx, 'knowledge_search');
          return { ok: true, note: null };
        } catch (e) {
          if (e instanceof AppError) return { ok: false, note: e.message };
          throw e;
        }
      },
      DOCS,
    );
    let vector: number[] | null = null;
    let note = pre.note;
    let call: {
      usage: Awaited<ReturnType<AiRunner['gateway']['embed']>>['usage'] | null;
      error: AiError | null;
      ms: number;
    } | null = null;
    if (pre.ok) {
      const started = performance.now();
      try {
        const r = await this.ai.gateway.embed([q.q], 'query');
        vector = r.vectors[0] ?? null;
        call = { usage: r.usage, error: null, ms: performance.now() - started };
      } catch (e) {
        if (!(e instanceof AiError)) throw e;
        call = { usage: e.usage, error: e, ms: performance.now() - started };
        note = 'Meaning search failed, so this is a search by words only.';
      }
    }
    return this.scope.run(
      req,
      READ,
      async (tx, ctx) => {
        if (call) {
          await this.ai.recordIn(tx, ctx, {
            feature: 'knowledge_search',
            provider: 'voyage',
            model: this.ai.gateway.embeddings?.model ?? 'unknown',
            usage: call.usage,
            status: call.error ? 'failed' : 'succeeded',
            errorCode: call.error?.code ?? null,
            latencyMs: call.ms,
          });
        }
        const hits = await searchChunks(
          tx,
          ctx.tenantId,
          q,
          vector,
          this.ai.gateway.embeddings?.model ?? null,
        );
        return { hits, semantic: vector !== null, semanticNote: vector ? null : note };
      },
      DOCS,
    );
  }

  private audit(tx: Tx, ctx: TenantCtx, action: string, id: string, metadata: Record<string, unknown>) {
    return appendAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action,
      entityType: 'knowledge_document',
      entityId: id,
      metadata,
      ip: ctx.ip,
    });
  }

  private async load(
    tx: Tx,
    ctx: TenantCtx,
    where: ReturnType<typeof sql>,
    limit: number,
  ): Promise<KnowledgeDocument[]> {
    const model = this.ai.gateway.embeddings?.model ?? null;
    const rows = await tx.execute<DocRow>(sql`
      select d.id, d.title, d.kind, d.status, d.version, d.body, d.source_note, d.created_at, d.updated_at,
             u.name as updated_by_name,
             (select count(*)::int from knowledge_chunks c where c.document_id = d.id) as chunks,
             (select count(*)::int from knowledge_chunks c where c.document_id = d.id and c.embedding_model = ${model}) as embedded
      from knowledge_documents d
      left join users u on u.id = d.updated_by
      where d.tenant_id = ${ctx.tenantId}::uuid ${where}
      order by d.id desc
      limit ${limit}`);
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      kind: r.kind,
      status: r.status,
      version: r.version,
      chunkCount: r.chunks,
      embeddedCount: r.embedded,
      updatedAt: new Date(r.updated_at).toISOString(),
      updatedByName: r.updated_by_name,
      body: r.body,
      sourceNote: r.source_note,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }
}

/** Reciprocal-rank fusion constant. */
const RRF_K = 60;

/** Words and meaning searches, fused by rank. Global plus the caller's tenant only. */
export async function searchChunks(
  tx: Tx,
  tenantId: string,
  q: z.infer<typeof knowledgeSearchQuery>,
  vector: number[] | null,
  model: string | null,
): Promise<KnowledgeSearchHit[]> {
  const scope =
    q.scope === 'business'
      ? sql`c.tenant_id = ${tenantId}::uuid`
      : q.scope === 'global'
        ? sql`c.tenant_id is null`
        : sql`(c.tenant_id is null or c.tenant_id = ${tenantId}::uuid)`;
  const live = sql`join knowledge_documents d on d.id = c.document_id and d.status = 'active' and d.version = c.document_version`;
  const words = await tx.execute<{ id: string }>(sql`
    select c.id from knowledge_chunks c ${live}, websearch_to_tsquery('english', ${q.q}) tq
    where c.search @@ tq and ${scope}
    order by ts_rank_cd(c.search, tq) desc, c.id
    limit 30`);
  let meaning: { id: string }[] = [];
  if (vector && model) {
    const lit = `[${vector.join(',')}]`;
    meaning = await tx.execute<{ id: string }>(sql`
      select c.id from knowledge_chunks c ${live}
      where c.embedding_model = ${model} and ${scope}
      order by c.embedding <=> ${lit}::vector, c.id
      limit 30`);
  }
  const score = new Map<string, { score: number; words: boolean; meaning: boolean }>();
  words.forEach((r, i) => {
    const s = score.get(r.id) ?? { score: 0, words: false, meaning: false };
    score.set(r.id, { ...s, score: s.score + 1 / (RRF_K + i + 1), words: true });
  });
  meaning.forEach((r, i) => {
    const s = score.get(r.id) ?? { score: 0, words: false, meaning: false };
    score.set(r.id, { ...s, score: s.score + 1 / (RRF_K + i + 1), meaning: true });
  });
  const top = [...score.entries()]
    .sort((a, b) => b[1].score - a[1].score || a[0].localeCompare(b[0]))
    .slice(0, q.limit);
  if (top.length === 0) return [];
  const ids = top.map(([id]) => id);
  const rows = await tx.execute<{
    id: string;
    document_id: string;
    title: string;
    tenant_id: string | null;
    source_type: 'species' | 'tenant_document';
    source_id: string | null;
    version: number;
    content: string;
    sources: { title: string; url: string | null }[];
  }>(sql`
    select c.id, c.document_id, d.title, c.tenant_id, d.source_type, d.source_id, d.version, c.content, d.sources
    from knowledge_chunks c join knowledge_documents d on d.id = c.document_id
    where c.id in (${sql.join(
      ids.map((i) => sql`${i}::uuid`),
      sql`, `,
    )})
      and (c.tenant_id is null or c.tenant_id = ${tenantId}::uuid)`);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return top.flatMap(([id, s]) => {
    const r = byId.get(id);
    if (!r) return [];
    return [
      {
        chunkId: r.id,
        documentId: r.document_id,
        documentTitle: r.title,
        scope: r.tenant_id === null ? ('global' as const) : ('business' as const),
        sourceType: r.source_type,
        sourceId: r.source_type === 'species' ? r.source_id : r.document_id,
        version: r.version,
        text: r.content,
        matchedBy:
          s.words && s.meaning ? ('both' as const) : s.meaning ? ('meaning' as const) : ('words' as const),
        score: Math.round(s.score * 10_000) / 10_000,
        sources: r.sources ?? [],
      },
    ];
  });
}

@Controller('knowledge')
export class KnowledgeDocumentsController {
  constructor(@Inject(KnowledgeDocumentsService) private readonly svc: KnowledgeDocumentsService) {}

  @Get('documents')
  list(
    @Query(new ZodPipe(knowledgeDocumentQuery)) q: z.infer<typeof knowledgeDocumentQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.list(req, q);
  }

  @Post('documents')
  create(
    @Body(new ZodPipe(createKnowledgeDocumentRequest)) body: z.infer<typeof createKnowledgeDocumentRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.create(req, body);
  }

  @Get('documents/:id')
  get(@Param('id', new ZodPipe(uuid)) id: string, @Req() req: AppRequest) {
    return this.svc.get(req, id);
  }

  @Patch('documents/:id')
  update(
    @Param('id', new ZodPipe(uuid)) id: string,
    @Body(new ZodPipe(updateKnowledgeDocumentRequest)) body: z.infer<typeof updateKnowledgeDocumentRequest>,
    @Req() req: AppRequest,
  ) {
    return this.svc.update(req, id, body);
  }

  @Get('search')
  search(
    @Query(new ZodPipe(knowledgeSearchQuery)) q: z.infer<typeof knowledgeSearchQuery>,
    @Req() req: AppRequest,
  ) {
    return this.svc.search(req, q);
  }
}

/** A passage the assistants may give a model as a numbered source. */
export interface RetrievedPassage {
  chunkId: string;
  documentId: string;
  title: string;
  scope: 'global' | 'business';
  sourceType: 'species' | 'tenant_document';
  sourceId: string | null;
  version: number;
  text: string;
  references: { title: string; url: string | null }[];
}

export interface RetrievalOptions {
  /** The question (and context words); passages matching any of its words are ranked. */
  text: string;
  /** The question's embedding, when meaning search may run. */
  vector: number[] | null;
  model: string | null;
  /** Include the business's own documents (plan feature ai.documents). */
  includeBusiness: boolean;
  /** Species the thread is about: the opening passages of their published documents always come first. */
  speciesIds: string[];
  limit: number;
}

/**
 * Retrieval for the care and health assistants (Milestone 9a, ADR-034). Unlike the search page, a
 * question's words are matched with OR (a natural question rarely has every word in one passage);
 * meaning search is fused in by rank when a vector is given; and the species the thread names
 * contribute their first passages whatever the question. Only active, current document versions,
 * global or the caller's tenant.
 */
export async function retrievePassages(
  tx: Tx,
  tenantId: string,
  o: RetrievalOptions,
): Promise<RetrievedPassage[]> {
  const scope = o.includeBusiness
    ? sql`(c.tenant_id is null or c.tenant_id = ${tenantId}::uuid)`
    : sql`c.tenant_id is null`;
  const live = sql`join knowledge_documents d on d.id = c.document_id and d.status = 'active' and d.version = c.document_version`;
  const pinned =
    o.speciesIds.length === 0
      ? []
      : await tx.execute<{ id: string }>(sql`
          select c.id from knowledge_chunks c ${live}
          where c.tenant_id is null and d.source_type = 'species'
            and d.source_id in (${sql.join(
              o.speciesIds.map((s) => sql`${s}::uuid`),
              sql`, `,
            )})
            and c.seq < 2
          order by d.source_id, c.seq`);
  const words = await tx.execute<{ id: string }>(sql`
    with q as (
      select to_tsquery('simple', replace(plainto_tsquery('english', ${o.text})::text, ' & ', ' | ')) as tq
    )
    select c.id from knowledge_chunks c ${live}, q
    where q.tq::text <> '' and c.search @@ q.tq and ${scope}
    order by ts_rank_cd(c.search, q.tq) desc, c.id
    limit 30`);
  let meaning: { id: string }[] = [];
  if (o.vector && o.model) {
    const lit = `[${o.vector.join(',')}]`;
    meaning = await tx.execute<{ id: string }>(sql`
      select c.id from knowledge_chunks c ${live}
      where c.embedding_model = ${o.model} and ${scope}
      order by c.embedding <=> ${lit}::vector, c.id
      limit 30`);
  }
  const score = new Map<string, number>();
  for (const list of [words, meaning])
    list.forEach((r, i) => score.set(r.id, (score.get(r.id) ?? 0) + 1 / (RRF_K + i + 1)));
  const ranked = [...score.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([id]) => id);
  const ids = [...new Set([...pinned.map((p) => p.id), ...ranked])].slice(0, o.limit);
  if (ids.length === 0) return [];
  const rows = await tx.execute<{
    id: string;
    document_id: string;
    title: string;
    tenant_id: string | null;
    source_type: 'species' | 'tenant_document';
    source_id: string | null;
    version: number;
    content: string;
    sources: { title: string; url: string | null }[] | null;
  }>(sql`
    select c.id, c.document_id, d.title, c.tenant_id, d.source_type, d.source_id, d.version, c.content, d.sources
    from knowledge_chunks c join knowledge_documents d on d.id = c.document_id
    where c.id in (${sql.join(
      ids.map((i) => sql`${i}::uuid`),
      sql`, `,
    )})
      and (c.tenant_id is null or c.tenant_id = ${tenantId}::uuid)`);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => {
    const r = byId.get(id);
    if (!r) return [];
    return [
      {
        chunkId: r.id,
        documentId: r.document_id,
        title: r.title,
        scope: r.tenant_id === null ? ('global' as const) : ('business' as const),
        sourceType: r.source_type,
        sourceId: r.source_type === 'species' ? r.source_id : r.document_id,
        version: r.version,
        text: r.content,
        references: r.sources ?? [],
      },
    ];
  });
}
