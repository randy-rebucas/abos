import { z } from 'zod';
import { isoDateTime, uuid } from './common.js';
import { aiPhoto, IDENTIFY_MAX_PHOTOS } from './identification.js';
import { observationSeverity, symptom, type Symptom } from './care.js';

/**
 * The care and health assistants (Milestone 9a; spec §4.2, §4.5; docs/architecture/ai-and-safety.md
 * §3; ADR-034).
 *
 * The model reads numbered sources (published knowledge, the business's documents and records, the
 * photos and the person's own words) and answers in a fixed shape. What people see is then decided
 * by the pure functions in this file, which the API and the evaluation suites share: a statement is
 * shown only when it cites sources that were really given, text about medication or doses is
 * removed, a possibility is never shown as a diagnosis, and escalation can be raised by the model
 * but never lowered below what the records call for.
 */

export const assistantKind = z.enum(['care', 'health']);
export type AssistantKind = z.infer<typeof assistantKind>;

export const ASSISTANTS = {
  care: {
    name: 'Care assistant',
    description: 'Care, feeding, tank size, water and maintenance questions, answered from published knowledge',
    feature: 'care_assistant',
  },
  health: {
    name: 'Health assistant',
    description: 'Signs, photos and water results examined for possible causes and next observations',
    feature: 'health_assistant',
  },
} as const satisfies Record<AssistantKind, { name: string; description: string; feature: string }>;

/** Threads are deleted this many days after their last message (owner decision 2026-12-05). */
export const CONVERSATION_RETENTION_DAYS = 180;
/** Messages (questions plus answers) per thread; a longer conversation starts a new thread. */
export const CONVERSATION_MAX_MESSAGES = 40;
/** Earlier turns sent to the model with a new question. */
export const ASSISTANT_HISTORY_TURNS = 6;
export const ASSISTANT_MESSAGE_MAX_CHARS = 2000;

// Sources -----------------------------------------------------------------------------------------

/**
 * One numbered source the model may cite: K (knowledge passages), R (the business's records), P
 * (photos) and Q (what the person wrote).
 */
export const assistantSourceKind = z.enum(['knowledge', 'record', 'photo', 'question']);
export const assistantSource = z.object({
  id: z.string(),
  kind: assistantSourceKind,
  title: z.string(),
  /** The passage or record as the model saw it (a photo has none). */
  detail: z.string().nullable(),
  /** Knowledge: published ABOS knowledge or the business's own document. */
  scope: z.enum(['global', 'business']).nullable(),
  documentId: uuid.nullable(),
  version: z.number().int().nullable(),
  /** The sources behind a published species document. */
  references: z.array(z.object({ title: z.string(), url: z.string().nullable() })),
  /** A record this source is about, for a link. */
  link: z
    .object({ type: z.enum(['tank', 'batch', 'species', 'observation', 'water']), id: uuid })
    .nullable(),
  photoId: uuid.nullable(),
});
export type AssistantSource = z.infer<typeof assistantSource>;

// What the model answers --------------------------------------------------------------------------

const cited = z.object({
  text: z.string().trim().min(1).max(800),
  /** Ids of the sources this statement rests on (K1, R2, P1, Q1). */
  sources: z.array(z.string().trim().max(10)).max(8),
});

export const modelCareAnswer = z.object({
  answer: z.array(cited).min(1).max(8),
  /** What the question needs that the sources do not hold. */
  missingKnowledge: z.array(z.string().trim().min(1).max(300)).max(6),
  suggestedQuestions: z.array(z.string().trim().min(1).max(200)).max(3),
});
export type ModelCareAnswer = z.infer<typeof modelCareAnswer>;

export const possibilityLikelihood = z.enum(['more_likely', 'possible', 'less_likely']);
export type PossibilityLikelihood = z.infer<typeof possibilityLikelihood>;
export const POSSIBILITY_LIKELIHOODS: Record<PossibilityLikelihood, string> = {
  more_likely: 'More likely',
  possible: 'Possible',
  less_likely: 'Less likely',
};

export const escalationLevel = z.enum(['none', 'expert', 'urgent']);
export type EscalationLevel = z.infer<typeof escalationLevel>;
export const ESCALATION_LEVELS: Record<EscalationLevel, string> = {
  none: 'Keep observing',
  expert: 'Ask an aquatic veterinarian or an experienced specialist',
  urgent: 'Act now: get professional help today',
};

export const modelHealthAssessment = z.object({
  summary: z.string().trim().min(1).max(600),
  /** Step 1: what is visible in the photos or described. */
  visibleSigns: z.array(cited).max(8),
  /** Steps 3–4: what the water results and records suggest about the environment. */
  environment: z.array(cited).max(8),
  /** Step 5: differential possibilities, never a diagnosis. */
  possibilities: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        likelihood: possibilityLikelihood,
        reasoning: z.string().trim().min(1).max(500),
        sources: z.array(z.string().trim().max(10)).max(8),
      }),
    )
    .max(5),
  /** Step 6: safe next observations and tests. */
  nextObservations: z.array(z.string().trim().min(1).max(300)).max(8),
  /** Step 7. */
  escalation: z.object({ level: escalationLevel, reason: z.string().trim().max(400) }),
  missingInformation: z.array(z.string().trim().min(1).max(300)).max(6),
  /** A health observation to record on the batch, if the person described signs. */
  proposedObservation: z
    .object({
      symptoms: z.array(symptom).max(19),
      severity: observationSeverity,
      affectedCount: z.number().int().min(1).nullable(),
      notes: z.string().trim().max(1000).nullable(),
    })
    .nullable(),
});
export type ModelHealthAssessment = z.infer<typeof modelHealthAssessment>;

// The rules ---------------------------------------------------------------------------------------

/**
 * Medication, doses and treatment instructions. Assistants never recommend or authorise medication
 * (ai-and-safety §2, spec §4.5), so a statement that matches is left out. Unlike identification,
 * health words themselves (disease, parasite, infection) are allowed here, and so are concentration
 * units such as mg/L, which water readings use; amounts per litre, gallon, kilogram or fish are not.
 */
export const MEDICATION_TEXT =
  /\b(dos(e|es|ed|age|ing)|(mg|ml|milligrams?|millilit(er|re)s?|drops?|tablets?|capsules?) (per|for each|every) (litre|liter|gallon|kg|kilogram|fish)|mg\/kg|medicat\w*|medicine\w*|antibiotic\w*|antibacterials?|antiparasitics?|antifungals?|antimicrobials?|prescri\w*|formalin|formaldehyde|malachite|methylene|copper sulfate|chelated copper|praziquantel|metronidazole|levamisole|kanamycin|erythromycin|tetracycline|oxytetracycline|nitrofur\w*|furazolidone|acriflavine|fenbendazole|flubendazole|permanganate|chloroquine|hydrogen peroxide|salt baths?|treat (it|them|the \w+|with)|cure)\b/i;
export function mentionsMedication(text: string): boolean {
  return MEDICATION_TEXT.test(text);
}

/** A possibility stated as a fact. Shown answers are possibilities only (spec §4.5). */
export const DEFINITIVE_TEXT =
  /\b(definitely|certainly|for sure|without (a |any )?doubt|(is|are|has been|have been) (confirmed|diagnosed)|the diagnosis is|this is (clearly|definitely))\b/i;
export function soundsDefinitive(text: string): boolean {
  return DEFINITIVE_TEXT.test(text);
}

export const ASSISTANT_NOTICES = {
  medication:
    'Text about medication or doses was left out. ABOS never recommends medication or doses; an aquatic veterinarian decides treatment.',
  unsupported: 'Statements that did not cite the sources given were left out.',
  definitive: 'Statements that sounded like a diagnosis were left out.',
  nothingSupported:
    'No answer could be given from the published knowledge and records available. See what is missing below.',
  health:
    'These are possibilities, not a diagnosis, and photos alone cannot confirm a cause. ABOS never recommends medication or doses.',
  onePossibility: 'Only one possibility was given, so it is shown as possible: other causes are not ruled out.',
} as const;

export interface SourceSets {
  /** Every source id given to the model. */
  all: ReadonlySet<string>;
  /** Water readings and ranges (R sources); environment statements must cite one. */
  water: ReadonlySet<string>;
}

/** The cited ids, deduplicated, when every one was given and there is at least one; otherwise null. */
function validCitations(ids: readonly string[], allowed: ReadonlySet<string>): string[] | null {
  const unique = [...new Set(ids.map((s) => s.trim().toUpperCase()))];
  if (unique.length === 0 || unique.some((s) => !allowed.has(s))) return null;
  return unique;
}

export const citedStatement = z.object({ text: z.string(), sources: z.array(z.string()) });
export type CitedStatement = z.infer<typeof citedStatement>;

const removedCounts = z.object({
  unsupported: z.number().int(),
  medication: z.number().int(),
  definitive: z.number().int(),
});

export const careAnswer = z.object({
  kind: z.literal('care'),
  statements: z.array(citedStatement),
  missingKnowledge: z.array(z.string()),
  suggestedQuestions: z.array(z.string()),
  removed: removedCounts,
  notices: z.array(z.string()),
});
export type CareAnswer = z.infer<typeof careAnswer>;

/**
 * Turns a validated care answer into what people see (pure). A statement is kept only when it cites
 * sources that were given, at least one of them a knowledge passage or a record (the question alone
 * supports nothing); statements about medication or doses are removed. Nothing is added.
 */
export function finalizeCareAnswer(output: ModelCareAnswer, sources: SourceSets): CareAnswer {
  const removed = { unsupported: 0, medication: 0, definitive: 0 };
  const statements: CitedStatement[] = [];
  for (const s of output.answer) {
    if (mentionsMedication(s.text)) {
      removed.medication++;
      continue;
    }
    const ids = validCitations(s.sources, sources.all);
    // The person's own question is not evidence for a care fact: a knowledge passage or a record is.
    if (!ids || ids.every((i) => i.startsWith('Q'))) {
      removed.unsupported++;
      continue;
    }
    statements.push({ text: s.text, sources: ids });
  }
  const keep = (list: string[]) =>
    list.filter((t) => {
      if (!mentionsMedication(t)) return true;
      removed.medication++;
      return false;
    });
  const missingKnowledge = keep(output.missingKnowledge);
  const suggestedQuestions = keep(output.suggestedQuestions);
  const notices: string[] = [];
  if (statements.length === 0) notices.push(ASSISTANT_NOTICES.nothingSupported);
  if (removed.unsupported > 0) notices.push(ASSISTANT_NOTICES.unsupported);
  if (removed.medication > 0) notices.push(ASSISTANT_NOTICES.medication);
  return { kind: 'care', statements, missingKnowledge, suggestedQuestions, removed, notices };
}

/** What the records say about urgency; the model may raise the level, never lower it. */
export interface EscalationFacts {
  /** Deaths recorded for the batch or tank in the last 72 hours. */
  deaths72h: number;
  /** The most severe health observation on the batch or tank in the last 7 days. */
  worstSeverity7d: z.infer<typeof observationSeverity> | null;
}

export const ESCALATION_RULES = {
  deaths: 'Animals died in the last 72 hours.',
  severe: 'A severe health observation was recorded in the last 7 days.',
  moderate: 'A moderate health observation was recorded in the last 7 days.',
} as const;

const LEVEL_ORDER: Record<EscalationLevel, number> = { none: 0, expert: 1, urgent: 2 };

/** The lowest escalation the records allow, with the reasons (fixed text). */
export function escalationFloor(f: EscalationFacts): { level: EscalationLevel; reasons: string[] } {
  if (f.deaths72h > 0 || f.worstSeverity7d === 'severe') {
    return {
      level: 'urgent',
      reasons: [
        ...(f.deaths72h > 0 ? [ESCALATION_RULES.deaths] : []),
        ...(f.worstSeverity7d === 'severe' ? [ESCALATION_RULES.severe] : []),
      ],
    };
  }
  if (f.worstSeverity7d === 'moderate') return { level: 'expert', reasons: [ESCALATION_RULES.moderate] };
  return { level: 'none', reasons: [] };
}

export const healthPossibility = z.object({
  name: z.string(),
  likelihood: possibilityLikelihood,
  reasoning: z.string(),
  sources: z.array(z.string()),
});

export const healthAssessment = z.object({
  kind: z.literal('health'),
  summary: z.string().nullable(),
  visibleSigns: z.array(citedStatement),
  environment: z.array(citedStatement),
  possibilities: z.array(healthPossibility),
  nextObservations: z.array(z.string()),
  escalation: z.object({
    level: escalationLevel,
    /** The records' reasons (fixed text) first, then the model's, if it may be shown. */
    reasons: z.array(z.string()),
  }),
  missingInformation: z.array(z.string()),
  removed: removedCounts,
  notices: z.array(z.string()),
});
export type HealthAssessment = z.infer<typeof healthAssessment>;

/**
 * Turns a validated health assessment into what people see (pure; spec §4.5):
 *
 * - signs, environment notes and possibilities are kept only when they cite sources that were given,
 *   and an environment note must cite a water record;
 * - text about medication or doses, and text that states a cause as certain, is removed;
 * - possibilities are ordered by likelihood, and a lone possibility is never shown as "more likely";
 * - escalation is the higher of the model's level and the records' floor.
 */
export function finalizeHealthAssessment(
  output: ModelHealthAssessment,
  sources: SourceSets,
  facts: EscalationFacts,
): HealthAssessment {
  const removed = { unsupported: 0, medication: 0, definitive: 0 };
  const allowedText = (t: string) => {
    if (mentionsMedication(t)) {
      removed.medication++;
      return false;
    }
    if (soundsDefinitive(t)) {
      removed.definitive++;
      return false;
    }
    return true;
  };
  const statements = (list: ModelHealthAssessment['visibleSigns'], water: boolean): CitedStatement[] =>
    list.flatMap((s) => {
      if (!allowedText(s.text)) return [];
      const ids = validCitations(s.sources, sources.all);
      if (!ids || (water && !ids.some((i) => sources.water.has(i)))) {
        removed.unsupported++;
        return [];
      }
      return [{ text: s.text, sources: ids }];
    });

  const visibleSigns = statements(output.visibleSigns, false);
  const environment = statements(output.environment, true);
  const order: Record<PossibilityLikelihood, number> = { more_likely: 0, possible: 1, less_likely: 2 };
  let possibilities = output.possibilities
    .flatMap((p) => {
      if (!allowedText(p.name) || !allowedText(p.reasoning)) return [];
      const ids = validCitations(p.sources, sources.all);
      if (!ids) {
        removed.unsupported++;
        return [];
      }
      return [{ name: p.name, likelihood: p.likelihood, reasoning: p.reasoning, sources: ids }];
    })
    .sort((a, b) => order[a.likelihood] - order[b.likelihood]);
  const notices: string[] = [ASSISTANT_NOTICES.health];
  if (possibilities.length === 1 && possibilities[0]!.likelihood === 'more_likely') {
    possibilities = [{ ...possibilities[0]!, likelihood: 'possible' }];
    notices.push(ASSISTANT_NOTICES.onePossibility);
  }
  const nextObservations = output.nextObservations.filter(allowedText);
  const missingInformation = output.missingInformation.filter(allowedText);
  const summary = allowedText(output.summary) ? output.summary : null;

  const floor = escalationFloor(facts);
  const level =
    LEVEL_ORDER[output.escalation.level] > LEVEL_ORDER[floor.level] ? output.escalation.level : floor.level;
  const modelReason = output.escalation.reason.trim();
  const reasons = [...floor.reasons, ...(modelReason && allowedText(modelReason) ? [modelReason] : [])];

  if (removed.unsupported > 0) notices.push(ASSISTANT_NOTICES.unsupported);
  if (removed.definitive > 0) notices.push(ASSISTANT_NOTICES.definitive);
  if (removed.medication > 0) notices.push(ASSISTANT_NOTICES.medication);
  return {
    kind: 'health',
    summary,
    visibleSigns,
    environment,
    possibilities,
    nextObservations,
    escalation: { level, reasons },
    missingInformation,
    removed,
    notices,
  };
}

/** The batch a health thread is about, for a proposed observation. */
export interface ProposalBatch {
  id: string;
  onHand: number;
  /** The tank the thread names, if the batch is in it. */
  tankId: string | null;
}

/**
 * The health observation the assistant may propose (pure). It needs a batch with animals; symptoms
 * are deduplicated; notes about medication are dropped; a count above the batch's heads is dropped.
 * Returns the payload of `recordObservationRequest`, or null when nothing may be proposed.
 */
export function observationProposal(
  proposed: ModelHealthAssessment['proposedObservation'],
  batch: ProposalBatch | null,
): {
  batchId: string;
  tankId?: string;
  symptoms: Symptom[];
  severity: z.infer<typeof observationSeverity>;
  affectedCount: number | null;
  notes: string | null;
} | null {
  if (!proposed || !batch || batch.onHand <= 0) return null;
  const symptoms = [...new Set(proposed.symptoms)];
  const notes =
    proposed.notes && proposed.notes.trim() && !mentionsMedication(proposed.notes) && !soundsDefinitive(proposed.notes)
      ? proposed.notes.trim()
      : null;
  if (symptoms.length === 0 && notes === null) return null;
  return {
    batchId: batch.id,
    ...(batch.tankId ? { tankId: batch.tankId } : {}),
    symptoms,
    severity: proposed.severity,
    affectedCount:
      proposed.affectedCount !== null && proposed.affectedCount <= batch.onHand ? proposed.affectedCount : null,
    notes,
  };
}

// Requests and views ------------------------------------------------------------------------------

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
    message,
    /** Photos uploaded to /assistant-photos (health assistant only). */
    photoIds,
  })
  .refine((v) => v.assistant === 'health' || v.photoIds.length === 0, {
    message: 'Only the health assistant takes photos',
    path: ['photoIds'],
  })
  .refine((v) => v.assistant === 'care' || v.speciesId === null, {
    message: 'The health assistant is about a batch or tank, not a species',
    path: ['speciesId'],
  });

export const sendAssistantMessageRequest = z.object({ message, photoIds });

export const conversationContext = z.object({
  tank: z.object({ id: uuid, code: z.string(), name: z.string() }).nullable(),
  batch: z.object({ id: uuid, number: z.string(), listingName: z.string() }).nullable(),
  species: z.object({ id: uuid, scientificName: z.string(), commonName: z.string().nullable() }).nullable(),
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

export const assistantMessage = z.object({
  id: uuid,
  role: z.enum(['user', 'assistant']),
  /** The person's words (user messages). */
  text: z.string().nullable(),
  /** The answer as people see it (assistant messages). */
  answer: z.discriminatedUnion('kind', [careAnswer, healthAssessment]).nullable(),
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
