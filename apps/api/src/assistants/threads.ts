import { AiError, type Usage } from '@abos/ai-sdk';
import {
  type AiPhoto,
  type AssistantAnswer,
  type AssistantKind,
  type AssistantMessage,
  type AssistantSource,
  ASSISTANT_HISTORY_TURNS,
  businessTurnText,
  consultantTurnText,
  CONVERSATION_MAX_MESSAGES,
  type Conversation,
  type ConversationSummary,
} from '@abos/contracts';
import { appendAudit, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import type { AiRunner } from '../ai/runner.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import type { StorageService } from '../common/storage.js';
import type { TenantCtx, TenantScope } from '../common/tenant-scope.js';
import { loadContext, type ThreadContext } from './context.js';

/**
 * What every assistant thread shares (Milestones 9a and 9b; ADR-034, ADR-035): the caller's own
 * threads, the 40-message limit, the view, the history sent to the model, the question's embedding
 * and saving a question with its answer.
 */

export const PLAN = { feature: 'ai.assistants' } as const;

export type ConversationRow = {
  id: string;
  user_id: string | null;
  assistant: AssistantKind;
  title: string;
  tank_id: string | null;
  batch_id: string | null;
  species_id: string | null;
  branch_id: string | null;
  message_count: number;
  last_message_at: string;
  expires_at: string;
  created_at: string;
};

const CONVERSATION_COLUMNS = sql.raw(`id, user_id, assistant, title, tank_id, batch_id, species_id, branch_id,
  message_count, last_message_at, expires_at, created_at`);

export type PhotoRow = {
  id: string;
  storage_key: string;
  width: number;
  height: number;
  size_bytes: number;
  expires_at: string;
  deleted_at: string | null;
};

type MessageRow = {
  id: string;
  role: 'user' | 'assistant';
  text: string | null;
  answer: AssistantAnswer | null;
  sources: AssistantSource[];
  ai_request_id: string | null;
  model: string | null;
  rating: 'helpful' | 'not_helpful' | null;
  proposal_id: string | null;
  proposal_number: string | null;
  proposal_status: 'pending' | 'confirmed' | 'rejected' | 'expired' | null;
  created_at: string;
};

/** A source as the model sees it. */
export interface NumberedSource extends AssistantSource {
  water: boolean;
}

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** A thread's title: the start of its first question. */
export function titleFor(message: string): string {
  return truncate(message.replace(/\s+/g, ' ').trim(), 80);
}

/** One past turn, as text, for the model's context. */
export function turnText(m: {
  role: 'user' | 'assistant';
  text: string | null;
  answer: AssistantAnswer | null;
}) {
  if (m.role === 'user') return `Person: ${m.text ?? ''}`;
  const a = m.answer;
  if (!a) return 'Assistant: (no answer)';
  switch (a.kind) {
    case 'care':
      return `Assistant: ${[...a.statements.map((s) => s.text), ...a.missingKnowledge.map((t) => `Not in the sources: ${t}`)].join(' ')}`;
    case 'health':
      return `Assistant: ${[
        a.summary ?? '',
        ...a.possibilities.map((p) => `Possibility (${p.likelihood.replace('_', ' ')}): ${p.name}.`),
        `Escalation: ${a.escalation.level}.`,
      ].join(' ')}`;
    case 'consultant':
      return `Assistant: ${consultantTurnText(a)}`;
    case 'business':
      return `Assistant: ${businessTurnText(a)}`;
  }
}

/** The thread's last turns, oldest first, as text. */
export async function historyText(tx: Tx, ctx: TenantCtx, conversationId: string): Promise<string[]> {
  const rows = await tx.execute<{
    role: 'user' | 'assistant';
    text: string | null;
    answer: AssistantAnswer | null;
  }>(sql`
    select role, text, answer from (
      select role, text, answer, created_at, id from ai_messages
      where tenant_id = ${ctx.tenantId}::uuid and conversation_id = ${conversationId}::uuid
      order by created_at desc, id desc limit ${ASSISTANT_HISTORY_TURNS * 2}) m
    order by created_at, id`);
  return rows.map(turnText);
}

/** The person's previous question in the thread (for retrieval), or ''. */
export async function previousQuestion(tx: Tx, ctx: TenantCtx, conversationId: string): Promise<string> {
  const rows = await tx.execute<{ text: string }>(sql`
    select text from ai_messages
    where tenant_id = ${ctx.tenantId}::uuid and conversation_id = ${conversationId}::uuid and role = 'user'
    order by created_at desc, id desc limit 1`);
  return rows[0]?.text ?? '';
}

export function checkRoom(conv: ConversationRow) {
  if (conv.message_count + 2 > CONVERSATION_MAX_MESSAGES)
    throw new AppError('invalid_status', 'This conversation is full. Start a new one to ask more.');
}

/** The caller's own thread, locked for the new turn. */
export async function ownConversation(tx: Tx, ctx: TenantCtx, id: string): Promise<ConversationRow> {
  const rows = await tx.execute<ConversationRow>(sql`
    select ${CONVERSATION_COLUMNS} from ai_conversations
    where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid and user_id = ${ctx.userId}::uuid
    for update`);
  const r = rows[0];
  if (!r) throw new AppError('not_found', 'Conversation not found.');
  return r;
}

/** The caller's threads, newest first. */
export async function listConversations(
  tx: Tx,
  ctx: TenantCtx,
  q: { assistant?: AssistantKind; limit: number },
  cursor: [string, string] | null,
): Promise<ConversationRow[]> {
  return tx.execute<ConversationRow>(sql`
    select ${CONVERSATION_COLUMNS} from ai_conversations
    where tenant_id = ${ctx.tenantId}::uuid and user_id = ${ctx.userId}::uuid
      ${q.assistant ? sql`and assistant = ${q.assistant}` : sql``}
      ${cursor ? sql`and (last_message_at, id) < (${cursor[0]}::timestamptz, ${cursor[1]}::uuid)` : sql``}
    order by last_message_at desc, id desc
    limit ${q.limit + 1}`);
}

export function summaryView(r: ConversationRow, context: ThreadContext): ConversationSummary {
  return {
    id: r.id,
    assistant: r.assistant,
    title: r.title,
    context,
    messageCount: r.message_count,
    lastMessageAt: new Date(r.last_message_at).toISOString(),
    expiresAt: new Date(r.expires_at).toISOString(),
    createdAt: new Date(r.created_at).toISOString(),
  };
}

export async function photoView(storage: StorageService, p: PhotoRow): Promise<AiPhoto> {
  const deleted = p.deleted_at !== null;
  return {
    id: p.id,
    url: deleted ? null : await storage.signedUrl(p.storage_key),
    width: p.width,
    height: p.height,
    sizeBytes: p.size_bytes,
    expiresAt: new Date(p.expires_at).toISOString(),
    deleted,
  };
}

/** The caller's thread with its messages. */
export async function loadConversation(
  tx: Tx,
  ctx: TenantCtx,
  storage: StorageService,
  id: string,
): Promise<Conversation> {
  const conv = (
    await tx.execute<ConversationRow>(sql`
      select ${CONVERSATION_COLUMNS} from ai_conversations
      where tenant_id = ${ctx.tenantId}::uuid and id = ${id}::uuid and user_id = ${ctx.userId}::uuid`)
  )[0];
  if (!conv) throw new AppError('not_found', 'Conversation not found.');
  const rows = await tx.execute<MessageRow>(sql`
    select m.id, m.role, m.text, m.answer, m.sources, m.ai_request_id, r.model, f.rating,
           m.proposal_id, p.number as proposal_number,
           case when p.status = 'pending' and p.expires_at <= now() then 'expired' else p.status end as proposal_status,
           m.created_at
    from ai_messages m
    left join ai_requests r on r.tenant_id = m.tenant_id and r.id = m.ai_request_id
    left join ai_feedback f on f.tenant_id = m.tenant_id and f.request_id = m.ai_request_id and f.user_id = ${ctx.userId}::uuid
    left join ai_proposals p on p.tenant_id = m.tenant_id and p.id = m.proposal_id
    where m.tenant_id = ${ctx.tenantId}::uuid and m.conversation_id = ${id}::uuid
    order by m.created_at, m.id`);
  const photoRows = await tx.execute<PhotoRow & { message_id: string }>(sql`
    select id, storage_key, width, height, size_bytes, expires_at, deleted_at, message_id from ai_photos
    where tenant_id = ${ctx.tenantId}::uuid and message_id in (
      select id from ai_messages where tenant_id = ${ctx.tenantId}::uuid and conversation_id = ${id}::uuid)
    order by created_at, id`);
  const photosBy = new Map<string, AiPhoto[]>();
  for (const p of photoRows) {
    const list = photosBy.get(p.message_id) ?? [];
    list.push(await photoView(storage, p));
    photosBy.set(p.message_id, list);
  }
  const businessDocuments = (
    await tx.execute<{ ok: boolean }>(sql`select app_has_feature('ai.documents') as ok`)
  )[0]!.ok;
  const messages: AssistantMessage[] = rows.map((m) => ({
    id: m.id,
    role: m.role,
    text: m.text,
    answer: m.answer,
    sources: m.sources ?? [],
    photos: photosBy.get(m.id) ?? [],
    aiRequestId: m.ai_request_id,
    model: m.model,
    feedback: m.rating,
    proposal:
      m.proposal_id && m.proposal_number && m.proposal_status
        ? { id: m.proposal_id, number: m.proposal_number, status: m.proposal_status }
        : null,
    createdAt: new Date(m.created_at).toISOString(),
  }));
  return {
    ...summaryView(conv, await loadContext(tx, ctx, conv)),
    messages,
    canReply: conv.message_count + 2 <= CONVERSATION_MAX_MESSAGES,
    businessDocuments,
  };
}

/** A new thread's id, taken before the model is called so the request log can name it. */
export async function newConversationId(tx: Tx): Promise<string> {
  return (await tx.execute<{ id: string }>(sql`select app_uuid_v7() as id`))[0]!.id;
}

/**
 * The question's embedding for meaning search, metered as knowledge search; null when it is not
 * allowed (switches, plan, credits) or fails, and retrieval then uses words only.
 */
export async function embedQuestion(
  ai: AiRunner,
  scope: TenantScope,
  req: AppRequest,
  allowed: boolean,
  text: string,
  conversationId: string | null,
): Promise<number[] | null> {
  if (!allowed) return null;
  const started = performance.now();
  let vector: number[] | null = null;
  let usage: Usage | null = null;
  let error: AiError | null = null;
  try {
    const r = await ai.gateway.embed([text], 'query');
    vector = r.vectors[0] ?? null;
    usage = r.usage;
  } catch (e) {
    if (!(e instanceof AiError)) throw e;
    error = e;
    usage = e.usage;
  }
  await scope.run(
    req,
    'ai.assist',
    (tx, ctx) =>
      ai.recordIn(tx, ctx, {
        feature: 'knowledge_search',
        provider: ai.gateway.embeddings?.provider ?? 'voyage',
        model: ai.gateway.embeddings?.model ?? 'unknown',
        usage,
        status: error ? 'failed' : 'succeeded',
        errorCode: error?.code ?? null,
        latencyMs: performance.now() - started,
        subjectType: 'ai_conversation',
        subjectId: conversationId,
      }),
    PLAN,
  );
  return vector;
}

/** Whether knowledge search may embed the question now (it is optional: words still work). */
export async function mayEmbed(ai: AiRunner, tx: Tx, ctx: TenantCtx): Promise<boolean> {
  try {
    await ai.clearIn(tx, ctx, 'knowledge_search');
    return true;
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    return false;
  }
}

export interface Turn {
  conversationId: string;
  isNew: boolean;
  assistant: AssistantKind;
  ids: { tankId: string | null; batchId: string | null; speciesId: string | null; branchId: string | null };
  message: string;
  answer: AssistantAnswer;
  sources: AssistantSource[];
  requestId: string;
  promptVersion: string;
  proposalId?: string | null;
  /** Photos to link to the question. */
  photoIds?: string[];
  /** Added to the audit row. */
  audit: Record<string, unknown>;
}

/** Saves a question and its answer (creating the thread on the first turn), with the audit row. */
export async function saveTurn(tx: Tx, ctx: TenantCtx, t: Turn): Promise<{ messageId: string }> {
  if (t.isNew) {
    await tx.execute(sql`
      insert into ai_conversations (id, tenant_id, user_id, assistant, title, tank_id, batch_id, species_id, branch_id, expires_at)
      values (${t.conversationId}::uuid, ${ctx.tenantId}::uuid, ${ctx.userId}::uuid, ${t.assistant},
              ${titleFor(t.message)}, ${t.ids.tankId}::uuid, ${t.ids.batchId}::uuid, ${t.ids.speciesId}::uuid,
              ${t.ids.branchId}::uuid, now())`);
  }
  const userMessage = (
    await tx.execute<{ id: string }>(sql`
      insert into ai_messages (tenant_id, conversation_id, role, text)
      values (${ctx.tenantId}::uuid, ${t.conversationId}::uuid, 'user', ${t.message})
      returning id`)
  )[0]!.id;
  if (t.photoIds && t.photoIds.length > 0) {
    await tx.execute(sql`
      update ai_photos set message_id = ${userMessage}::uuid
      where tenant_id = ${ctx.tenantId}::uuid and id in (${sql.join(
        t.photoIds.map((x) => sql`${x}::uuid`),
        sql`, `,
      )})`);
  }
  const messageId = (
    await tx.execute<{ id: string }>(sql`
      insert into ai_messages (tenant_id, conversation_id, role, answer, sources, ai_request_id, prompt_version, proposal_id)
      values (${ctx.tenantId}::uuid, ${t.conversationId}::uuid, 'assistant', ${JSON.stringify(t.answer)}::jsonb,
              ${JSON.stringify(t.sources)}::jsonb, ${t.requestId}::uuid, ${t.promptVersion}, ${t.proposalId ?? null}::uuid)
      returning id`)
  )[0]!.id;
  await tx.execute(sql`
    update ai_conversations set message_count = message_count + 2, last_message_at = now()
    where tenant_id = ${ctx.tenantId}::uuid and id = ${t.conversationId}::uuid`);
  await appendAudit(tx, {
    tenantId: ctx.tenantId,
    actorUserId: ctx.userId,
    action: 'ai.assistant_answered',
    entityType: 'ai_conversation',
    entityId: t.conversationId,
    metadata: {
      assistant: t.assistant,
      messageId,
      aiRequestId: t.requestId,
      sources: t.sources.length,
      ...t.audit,
    },
    ip: ctx.ip,
  });
  return { messageId };
}
