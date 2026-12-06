import { z } from 'zod';
import { isoDateTime, uuid } from './common.js';
import { type Feature } from './entitlements.js';
import { type Permission } from './permissions.js';
import { recordObservationRequest } from './care.js';
import { createPurchaseOrderRequest } from './procurement.js';

/**
 * AI foundation (Milestone 8a; docs/architecture/ai-and-safety.md; ADR-010, ADR-032).
 *
 * Every model call goes through the model gateway, is checked against the tenant's monthly AI
 * credits first, and is written to the insert-only AI request log after. AI never writes business
 * data: it creates proposals that a person with the right permission confirms.
 */

/** One AI credit is this many micro-US-dollars of provider cost (US$0.01). */
export const CREDIT_MICROS = 10_000;

/** Credits for a cost in micro-dollars, to two decimals (display only; limits compare micro-dollars). */
export function creditsFor(costMicros: number): number {
  return Math.round(costMicros / (CREDIT_MICROS / 100)) / 100;
}

/**
 * Metered AI features. Each can be switched off platform-wide; language features also choose their
 * model. A feature with an entitlement is in the plans that include it. Embedding features always
 * use the gateway's configured embedding model, because stored vectors and queries must match.
 */
export interface AiFeatureDef {
  name: string;
  description: string;
  kind: 'language' | 'vision' | 'embedding';
  /** The plan feature that must be on; null: any plan with AI credits. */
  entitlement: Feature | null;
}

export const AI_FEATURES = {
  knowledge_indexing: {
    name: 'Knowledge indexing',
    description: 'Embeds knowledge documents so they can be found by meaning',
    kind: 'embedding',
    entitlement: null,
  },
  knowledge_search: {
    name: 'Knowledge search',
    description: 'Searches knowledge documents by meaning as well as by words',
    kind: 'embedding',
    entitlement: null,
  },
  identification: {
    name: 'Fish identification',
    description: 'Suggests the species in photos, with look-alikes and limitations',
    kind: 'vision',
    entitlement: 'ai.identification',
  },
  compatibility_explanation: {
    name: 'Compatibility explanations',
    description: 'Words a compatibility verdict in plain language; the rules decide the verdict',
    kind: 'language',
    entitlement: null,
  },
  care_assistant: {
    name: 'Care assistant',
    description: "Answers care questions from published knowledge and the business's records, with sources",
    kind: 'language',
    entitlement: 'ai.assistants',
  },
  health_assistant: {
    name: 'Health assistant',
    description:
      'Examines signs, photos and water results for possible causes and next observations; never medication',
    kind: 'vision',
    entitlement: 'ai.assistants',
  },
  aquarium_consultant: {
    name: 'Aquarium consultant',
    description:
      "Plans an aquarium from the business's catalog, prices and stock; prices and the budget are worked out by ABOS",
    kind: 'language',
    entitlement: 'ai.assistants',
  },
  business_assistant: {
    name: 'Business assistant',
    description: 'Chooses fixed read-only reports for a question and words the answer from their figures',
    kind: 'language',
    entitlement: 'ai.assistants',
  },
} as const satisfies Record<string, AiFeatureDef>;
export type AiFeature = keyof typeof AI_FEATURES;
export const AI_FEATURE_KEYS = Object.keys(AI_FEATURES) as AiFeature[];
export const aiFeature = z.enum(AI_FEATURE_KEYS as [AiFeature, ...AiFeature[]]);

export const aiEffort = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);

export const aiRequestStatus = z.enum(['succeeded', 'failed', 'refused', 'invalid_output']);
export type AiRequestStatus = z.infer<typeof aiRequestStatus>;

// Usage and settings ------------------------------------------------------------------------------

export const aiUsage = z.object({
  /** The tenant's own switch; off means no AI request runs. */
  enabled: z.boolean(),
  /** First and last day of the current calendar month in the business's time zone. */
  periodStart: z.iso.date(),
  periodEnd: z.iso.date(),
  creditsUsed: z.number(),
  /** null: unlimited. */
  creditLimit: z.number().int().nullable(),
  /** Credits left this month; null when unlimited. */
  creditsLeft: z.number().nullable(),
  providers: z.object({ language: z.boolean(), embeddings: z.boolean() }),
  byFeature: z.array(
    z.object({ feature: z.string(), name: z.string(), requests: z.number().int(), credits: z.number() }),
  ),
  /** Features switched off platform-wide. */
  disabledFeatures: z.array(z.string()),
});
export type AiUsage = z.infer<typeof aiUsage>;

export const aiSettings = z.object({ enabled: z.boolean() });
export const updateAiSettingsRequest = z.object({ enabled: z.boolean() });

// The request log ---------------------------------------------------------------------------------

export const aiFeedbackRating = z.enum(['helpful', 'not_helpful']);

export const aiRequestView = z.object({
  id: uuid,
  feature: z.string(),
  featureName: z.string(),
  model: z.string(),
  status: aiRequestStatus,
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  images: z.number().int(),
  credits: z.number(),
  latencyMs: z.number().int(),
  errorCode: z.string().nullable(),
  subjectType: z.string().nullable(),
  subjectId: uuid.nullable(),
  userName: z.string().nullable(),
  createdAt: isoDateTime,
  feedback: z
    .object({ rating: aiFeedbackRating, comment: z.string().nullable(), userName: z.string().nullable() })
    .nullable(),
});
export type AiRequestView = z.infer<typeof aiRequestView>;
export const aiRequestPage = z.object({ items: z.array(aiRequestView), nextCursor: z.string().nullable() });

export const aiRequestQuery = z.object({
  feature: z.string().max(60).optional(),
  status: aiRequestStatus.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const aiFeedbackRequest = z.object({
  rating: aiFeedbackRating,
  comment: z.string().trim().max(2000).nullable().default(null),
});

// Proposals (ADR-010) -----------------------------------------------------------------------------

/**
 * What AI may propose. Confirming runs the owning module's own service with the permission and
 * plan feature named here; the proposal's payload is validated with the same schema that module's
 * route uses.
 */
export const PROPOSAL_KINDS = {
  'purchase_order.draft': {
    name: 'Draft purchase order',
    permission: 'procurement.manage',
    feature: 'procurement',
    payload: createPurchaseOrderRequest,
  },
  'health_observation.record': {
    name: 'Health observation',
    permission: 'health.record',
    feature: 'health',
    payload: recordObservationRequest,
  },
} as const satisfies Record<
  string,
  { name: string; permission: Permission; feature: Feature; payload: z.ZodType }
>;
export type ProposalKind = keyof typeof PROPOSAL_KINDS;
export const proposalKind = z.enum(Object.keys(PROPOSAL_KINDS) as [ProposalKind, ...ProposalKind[]]);

export const proposalStatus = z.enum(['pending', 'confirmed', 'rejected', 'expired']);
export type ProposalStatus = z.infer<typeof proposalStatus>;

/** Days a pending proposal stays open before it expires. */
export const PROPOSAL_EXPIRY_DAYS = 14;

export const proposalView = z.object({
  id: uuid,
  number: z.string(),
  kind: proposalKind,
  kindName: z.string(),
  status: proposalStatus,
  summary: z.string(),
  /** Why AI proposed it, in plain words, with what it was based on. */
  rationale: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()),
  aiRequestId: uuid.nullable(),
  expiresAt: isoDateTime,
  createdAt: isoDateTime,
  createdByName: z.string().nullable(),
  decidedAt: isoDateTime.nullable(),
  decidedByName: z.string().nullable(),
  decisionNote: z.string().nullable(),
  /** What confirming created, for a link. */
  resultType: z.string().nullable(),
  resultId: uuid.nullable(),
  /** The caller has the permission confirming needs. */
  canConfirm: z.boolean(),
});
export type ProposalView = z.infer<typeof proposalView>;
export const proposalPage = z.object({ items: z.array(proposalView), nextCursor: z.string().nullable() });

export const proposalQuery = z.object({
  status: proposalStatus.optional(),
  kind: proposalKind.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const confirmProposalRequest = z.object({
  /** The person may correct the proposal before confirming; it is validated like a fresh request. */
  payload: z.record(z.string(), z.unknown()).optional(),
  note: z.string().trim().max(500).nullable().default(null),
});
export const rejectProposalRequest = z.object({ reason: z.string().trim().min(1).max(500) });

// Knowledge documents and search ------------------------------------------------------------------

export const KNOWLEDGE_DOCUMENT_MAX_CHARS = 200_000;

export const knowledgeDocumentStatus = z.enum(['active', 'archived']);
export const knowledgeDocumentKind = z.enum(['care_sheet', 'policy', 'procedure', 'product_info', 'other']);
export const KNOWLEDGE_DOCUMENT_KINDS: Record<z.infer<typeof knowledgeDocumentKind>, string> = {
  care_sheet: 'Care sheet',
  policy: 'Policy',
  procedure: 'Procedure',
  product_info: 'Product information',
  other: 'Other',
};

export const knowledgeDocumentSummary = z.object({
  id: uuid,
  title: z.string(),
  kind: knowledgeDocumentKind,
  status: knowledgeDocumentStatus,
  version: z.number().int(),
  chunkCount: z.number().int(),
  /** Chunks with an embedding for the current model; the rest are found by words only. */
  embeddedCount: z.number().int(),
  updatedAt: isoDateTime,
  updatedByName: z.string().nullable(),
});
export type KnowledgeDocumentSummary = z.infer<typeof knowledgeDocumentSummary>;
export const knowledgeDocument = knowledgeDocumentSummary.extend({
  body: z.string(),
  sourceNote: z.string().nullable(),
  createdAt: isoDateTime,
});
export type KnowledgeDocument = z.infer<typeof knowledgeDocument>;
export const knowledgeDocumentPage = z.object({
  items: z.array(knowledgeDocumentSummary),
  nextCursor: z.string().nullable(),
});

export const knowledgeDocumentQuery = z.object({
  q: z.string().trim().max(80).optional(),
  status: knowledgeDocumentStatus.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const createKnowledgeDocumentRequest = z.object({
  title: z.string().trim().min(1).max(200),
  kind: knowledgeDocumentKind.default('other'),
  body: z.string().trim().min(1).max(KNOWLEDGE_DOCUMENT_MAX_CHARS),
  /** Where the text came from (author, supplier, link). */
  sourceNote: z.string().trim().max(500).nullable().default(null),
});
export const updateKnowledgeDocumentRequest = z
  .object({
    title: z.string().trim().min(1).max(200),
    kind: knowledgeDocumentKind,
    body: z.string().trim().min(1).max(KNOWLEDGE_DOCUMENT_MAX_CHARS),
    sourceNote: z.string().trim().max(500).nullable(),
    status: knowledgeDocumentStatus,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const knowledgeSearchQuery = z.object({
  q: z.string().trim().min(2).max(300),
  scope: z.enum(['all', 'business', 'global']).default('all'),
  limit: z.coerce.number().int().min(1).max(20).default(8),
});

export const knowledgeSearchHit = z.object({
  chunkId: uuid,
  documentId: uuid,
  documentTitle: z.string(),
  /** global: published ABOS knowledge; business: the caller's own documents. */
  scope: z.enum(['global', 'business']),
  sourceType: z.enum(['species', 'tenant_document']),
  sourceId: uuid.nullable(),
  version: z.number().int(),
  text: z.string(),
  matchedBy: z.enum(['words', 'meaning', 'both']),
  score: z.number(),
  /** The sources behind a global document's facts. */
  sources: z.array(z.object({ title: z.string(), url: z.string().nullable() })),
});
export type KnowledgeSearchHit = z.infer<typeof knowledgeSearchHit>;
export const knowledgeSearchResult = z.object({
  hits: z.array(knowledgeSearchHit),
  /** False when no embedding provider was available: words-only search. */
  semantic: z.boolean(),
  /** Why meaning search was not used, when it was not. */
  semanticNote: z.string().nullable(),
});

export type KnowledgeSearchResult = z.infer<typeof knowledgeSearchResult>;

// Control plane -----------------------------------------------------------------------------------

export const platformAiFeature = z.object({
  feature: z.string(),
  name: z.string(),
  description: z.string(),
  kind: z.enum(['language', 'vision', 'embedding']),
  entitlement: z.string().nullable(),
  enabled: z.boolean(),
  /** Language and vision features only; embedding features use the gateway's model. */
  model: z.string().nullable(),
  effort: aiEffort.nullable(),
  updatedAt: isoDateTime.nullable(),
});
export type PlatformAiFeature = z.infer<typeof platformAiFeature>;

export const updatePlatformAiFeatureRequest = z
  .object({ enabled: z.boolean(), model: z.string().max(60).nullable(), effort: aiEffort.nullable() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const platformAiOverview = z.object({
  providers: z.object({
    language: z.boolean(),
    embeddings: z.boolean(),
    embeddingModel: z.string().nullable(),
  }),
  models: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      kind: z.enum(['language', 'embedding']),
      vision: z.boolean(),
      inputUsdPerMTok: z.number(),
      outputUsdPerMTok: z.number(),
    }),
  ),
  features: z.array(platformAiFeature),
  month: z.object({
    start: z.iso.date(),
    requests: z.number().int(),
    credits: z.number(),
    costUsd: z.number(),
    failed: z.number().int(),
  }),
  tenants: z.array(
    z.object({
      tenantId: uuid,
      tenantName: z.string(),
      requests: z.number().int(),
      credits: z.number(),
      creditLimit: z.number().int().nullable(),
    }),
  ),
  index: z.object({
    globalDocuments: z.number().int(),
    tenantDocuments: z.number().int(),
    chunks: z.number().int(),
    embedded: z.number().int(),
  }),
});
export type PlatformAiOverview = z.infer<typeof platformAiOverview>;

export const aiEvaluationRun = z.object({
  id: uuid,
  suite: z.string(),
  feature: z.string(),
  model: z.string().nullable(),
  cases: z.number().int(),
  passed: z.number().int(),
  score: z.number(),
  threshold: z.number(),
  ok: z.boolean(),
  gitRef: z.string().nullable(),
  notes: z.string().nullable(),
  createdAt: isoDateTime,
});
export type AiEvaluationRun = z.infer<typeof aiEvaluationRun>;
export const aiEvaluationRunList = z.object({ items: z.array(aiEvaluationRun) });

export const reindexResult = z.object({ species: z.number().int(), chunks: z.number().int() });
