import { z } from 'zod';
import {
  ASSISTANT_MESSAGE_MAX_CHARS,
  assistantKind,
  assistantSource,
  careAnswer,
  healthAssessment,
} from './assistants.js';
import { businessAnswer } from './business-assistant.js';
import { isoDateTime, uuid } from './common.js';
import { consultantPlan } from './consultant.js';
import { aiPhoto, IDENTIFY_MAX_PHOTOS } from './identification.js';

/**
 * Assistant threads (Milestones 9a and 9b; ADR-034, ADR-035): the requests and views shared by the
 * care, health, consultant and business assistants.
 */

const message = z.string().trim().min(1).max(ASSISTANT_MESSAGE_MAX_CHARS);
const photoIds = z
  .array(uuid)
  .max(IDENTIFY_MAX_PHOTOS)
  .refine((ids) => new Set(ids).size === ids.length, 'A photo is listed twice')
  .default([]);

export const startConversationRequest = z
  .object({
    assistant: assistantKind,
    /** What the thread is about; each is optional. */
    tankId: uuid.nullable().default(null),
    batchId: uuid.nullable().default(null),
    /** A published species (care assistant only). */
    speciesId: uuid.nullable().default(null),
    /** The branch whose prices and stock the consultant uses (consultant only). */
    branchId: uuid.nullable().default(null),
    message,
    /** Photos uploaded to /assistant-photos (health assistant only). */
    photoIds,
  })
  .refine((v) => v.assistant === 'health' || v.photoIds.length === 0, {
    message: 'Only the health assistant takes photos',
    path: ['photoIds'],
  })
  .refine((v) => v.assistant === 'care' || v.speciesId === null, {
    message: 'Only the care assistant is about a species',
    path: ['speciesId'],
  })
  .refine((v) => v.assistant === 'consultant' || v.branchId === null, {
    message: 'Only the aquarium consultant takes a branch',
    path: ['branchId'],
  })
  .refine(
    (v) => v.assistant === 'care' || v.assistant === 'health' || (v.tankId === null && v.batchId === null),
    {
      message: 'The consultant and the business assistant are not about a tank or batch',
      path: ['tankId'],
    },
  );

export const sendAssistantMessageRequest = z.object({ message, photoIds });

export const conversationContext = z.object({
  tank: z.object({ id: uuid, code: z.string(), name: z.string() }).nullable(),
  batch: z.object({ id: uuid, number: z.string(), listingName: z.string() }).nullable(),
  species: z.object({ id: uuid, scientificName: z.string(), commonName: z.string().nullable() }).nullable(),
  branch: z.object({ id: uuid, code: z.string(), name: z.string() }).nullable(),
});

export const conversationSummary = z.object({
  id: uuid,
  assistant: assistantKind,
  title: z.string(),
  context: conversationContext,
  messageCount: z.number().int(),
  lastMessageAt: isoDateTime,
  /** When the worker deletes the thread, unless another message moves it on. */
  expiresAt: isoDateTime,
  createdAt: isoDateTime,
});
export type ConversationSummary = z.infer<typeof conversationSummary>;
export const conversationPage = z.object({
  items: z.array(conversationSummary),
  nextCursor: z.string().nullable(),
});
export const conversationQuery = z.object({
  assistant: assistantKind.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const assistantAnswer = z.discriminatedUnion('kind', [
  careAnswer,
  healthAssessment,
  consultantPlan,
  businessAnswer,
]);
export type AssistantAnswer = z.infer<typeof assistantAnswer>;

export const assistantMessage = z.object({
  id: uuid,
  role: z.enum(['user', 'assistant']),
  /** The person's words (user messages). */
  text: z.string().nullable(),
  /** The answer as people see it (assistant messages). */
  answer: assistantAnswer.nullable(),
  /** The numbered sources the answer could cite. */
  sources: z.array(assistantSource),
  photos: z.array(aiPhoto),
  aiRequestId: uuid.nullable(),
  model: z.string().nullable(),
  /** The caller's rating of this answer. */
  feedback: z.enum(['helpful', 'not_helpful']).nullable(),
  /** A health observation the assistant proposed, waiting for a person (ADR-010). */
  proposal: z
    .object({ id: uuid, number: z.string(), status: z.enum(['pending', 'confirmed', 'rejected', 'expired']) })
    .nullable(),
  createdAt: isoDateTime,
});
export type AssistantMessage = z.infer<typeof assistantMessage>;

export const conversation = conversationSummary.extend({
  messages: z.array(assistantMessage),
  /** False once the thread has CONVERSATION_MAX_MESSAGES messages. */
  canReply: z.boolean(),
  /** Whether business documents are searched (plan feature ai.documents). */
  businessDocuments: z.boolean(),
});
export type Conversation = z.infer<typeof conversation>;
