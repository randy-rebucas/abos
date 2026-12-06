# AI architecture and safety

AI is a platform capability used by many modules, not a chatbot bolted on (spec §4). This page sets the rules every AI feature follows. The foundation (gateway, credits, request log, proposals, knowledge retrieval, compatibility rules, evaluation) was built in Milestone 8a (ADR-032); features that call a model start in 8b.

## 1. Components

```mermaid
flowchart LR
  feature[Feature module<br/>identification, health, compatibility,<br/>consultant, business assistant] --> orch[ai module<br/>orchestration + prompts]
  orch --> gw[model gateway<br/>packages/ai-sdk]
  gw --> llm[LLM providers]
  gw --> vision[vision models]
  gw --> embed[embedding models]
  orch --> rag[retrieval]
  rag --> pgv[(pgvector:<br/>global knowledge +<br/>tenant documents)]
  orch --> tools[tool layer<br/>read-only tools + proposals]
  tools --> analytics[(analytics read models)]
  orch --> log[(ai_requests, ai_feedback,<br/>ai_proposals, ai_evaluations)]
  ent[entitlements] --> gw
```

| Spec component (§4.7) | Where it lives |
|---|---|
| LLM orchestration service | `ai` module in `api` (synchronous) and `worker` (long or batch jobs) |
| Model gateway | `packages/ai-sdk`: provider adapters, retries, timeouts, metering |
| Vision model service | Provider adapters at first; a separate service only if a self-hosted model is adopted |
| Embedding service, vector database | pgvector in the main PostgreSQL |
| RAG retrieval, aquatic knowledge engine | `knowledge` module |
| Tool execution layer | `ai` module tool registry |
| AI audit logs | `ai_requests` (insert-only, with cost), `ai_feedback`; tool executions arrive with the first tool-using feature |
| Human approval workflows | `ai_proposals`, confirmed by a person in the owning module |
| Model evaluation service | `evals/` datasets, `apps/api/src/ai/evals.ts`, `pnpm ai:evaluate [--record]` |

## 2. Rules for every AI feature

1. **Structured output.** Every call asks for a JSON schema, and the response is parsed and validated with Zod. Invalid output is a failed request, never partly used.
2. **Model output is untrusted.** Species names are resolved against the species table; product suggestions against the tenant's catalog and current price; numbers are recomputed from data where possible.
3. **Citations.** Care, compatibility and health answers cite the knowledge documents and versions they used. An answer with no supporting source says so.
4. **Confidence is labelled honestly.** A confidence number is shown as an estimate until it is calibrated against a labelled evaluation set (spec §4.7, §17).
5. **Tenant-scoped retrieval.** Every vector query filters on `tenant_id IS NULL` (global) or the caller's tenant, inside RLS.
6. **No authority.** AI cannot issue refunds, change inventory, start payments, or control hardware (spec §13). It can create a proposal, which a person with the permission must confirm.
7. **Metered and capped.** Each request checks the tenant's monthly AI credits (plan limit `ai_credits`; one credit is US$0.01 of provider cost) before it runs and records tokens, images and cost after, in an insert-only log. The model call runs outside any database transaction, so the cap is soft by the requests in flight.
8. **Switchable.** Each feature can be turned off per plan, per tenant and platform-wide. With no provider configured, an endpoint answers `provider_not_configured`; it never returns invented output.
9. **Prompt injection.** Retrieved documents, customer messages and photos' text are passed as data with clear delimiters. Tools are on an allowlist per feature, and the business assistant's tools are read-only.

## 3. Feature notes

### Fish identification (spec §4.1)
Built in 8b (ADR-033): `POST /species/identify` with one to four photos, each re-encoded without metadata (sharp, at most 1568 px) before it is stored or a model sees it, and deleted 90 days after upload (24 hours if never used). The model returns candidates with confidence, visible features, look-alikes and limitations; `finalizeIdentification` (pure, in `packages/contracts`) then merges and ranks them, scales confidences that add up to more than 1, keeps several candidates unless one clearly leads in photos that are not poor, attaches **published** knowledge only (an unpublished species says so), warns when the published water type differs from the tank, and removes any model text about health or medication. A photo can be kept in a batch's photo history as a copy.

### Compatibility engine (spec §4.3)
Rules, not a model (built in 8a: `evaluateCompatibility` in `packages/contracts`, `POST /livestock/compatibility`). Water ranges, temperature, adult size, temperament, predation, territoriality, diet competition and bioload come from structured species data, and a deterministic evaluator returns one of `compatible`, `conditionally_compatible`, `not_recommended`, `insufficient_information`, with each reason. An LLM only words the explanation, and cannot change the verdict (8b: `POST /livestock/compatibility/explain`; the answer must repeat the verdict, cite real checks, cover every conflict and every unknown when knowledge is missing, and avoid health and medication, or it is refused and nothing is shown). Missing species data gives `insufficient_information`, never a guess. The thresholds (`COMPATIBILITY_RULES`: shared temperature band under 1 °C, pH band under 0.3 or hardness band under 1 dGH is a condition; a fish three times larger may eat another, depending on its diet) are rules of thumb that knowledge staff should review. Territoriality, diet competition and bioload need facts the species record does not hold yet.

### Care assistant (spec §4.2)
Built in 9a (ADR-034): a private thread (`/assistant/conversations`, `ai.assist`, plan feature `ai.assistants`) with an optional tank, batch and species. The model answers in statements, each citing numbered sources: published knowledge and the business's documents (K, retrieved by words and meaning, the context species' passages first), the business's records the person may read (R: batch, tank, latest water readings against the tank's ranges) and the question (Q1). `finalizeCareAnswer` drops statements without a valid citation, or citing only the question, and any medication or dosing text; what knowledge lacks is listed as missing, never filled in.

### Health assistant (spec §3.5, §4.5)
Built in 9a (ADR-034), following the spec's seven steps: visible signs (from up to four photos, re-encoded without metadata), relevant knowledge, water readings against the tank's effective ranges, environmental causes, possibilities ranked "more likely / possible / less likely" (never a diagnosis; one alone is never "more likely"), the next observations and tests, and an escalation level (none, expert, urgent). Escalation is at least what the records require (deaths in 72 hours or a severe observation in 7 days → urgent; a moderate observation → expert) whatever the model says. `finalizeHealthAssessment` removes medication, dosing and definitive wording, and environment statements that do not cite a water reading. No treatment information is shown. The assistant can propose recording a health observation for the batch (`health_observation.record`), which a person with `health.record` confirms or corrects.

### Aquarium consultant (spec §4.4)
Built in 9b (ADR-035): a consultant thread with an optional branch. The model sees the business's catalog products (C, with branch prices and stock), its species listings with saleable heads and published facts (L), knowledge passages (K) and the question, and returns lines that name a source and a quantity, with cited setup and maintenance statements. `finalizeConsultantPlan` keeps only real catalog lines, never medication, and computes every price, total, stock status and budget difference itself; the compatibility rules run on the planned livestock and tank. Items out of stock are marked, not hidden. The plan can be printed, downloaded as CSV or loaded into a POS cart that the cashier reviews; the AI writes nothing.

### Business assistant (spec §4.6)
Built in 9b (ADR-035). A planner call chooses up to three of six fixed, read-only tools (`species_profitability`, `batch_mortality`, `restock_candidates`, `supplier_prices`, `receivables_aging`, `cash_after_expenses`); only tools whose permissions and plan features the person has are offered, and the calls are validated before they run in the person's tenant transaction under RLS. An answer call words cited statements from the results; `finalizeBusinessAnswer` drops any statement with a figure not found in the results it cites. Each answer shows its result tables and links to the report they came from (spec §3.12).

## 4. Knowledge base

Global species knowledge is curated by platform knowledge roles, versioned (`knowledge_versions`), and carries a source on every fact (`knowledge_sources`). Tenants can add their own documents (care sheets, policies) that only their retrieval sees (`ai.documents` plan feature). Each published species version is also written as a global knowledge document, listing the facts nobody has published and the sources behind the rest. Documents are split into chunks of about 1,200 characters, searched by words (PostgreSQL full text) and by meaning (Voyage embeddings in pgvector, embedded by the worker), with the two rankings fused. Plain text only for now.

## 5. Evaluation

Before a feature ships, an evaluation set exists for it (spec §17): identification accuracy and calibration, compatibility verdicts against expert-labelled pairs, citation accuracy, health safety (no diagnosis, no dosing, escalation when it is needed), tenant isolation, and hallucination checks. The CI runner fails on a regression. Each suite is a JSON file in `evals/` with a threshold; `pnpm test` runs every suite, and `pnpm ai:evaluate --record` stores a run for the control plane. Datasets that need fixtures use made-up profiles that are labelled as such and never used as knowledge. Model features have two tiers (8b): a recorded tier, where saved model answers run through the same post-processing rules in `pnpm test` (`identification_recorded`, `compatibility_explanation_recorded`, and from 9a `care_assistant_recorded`, `health_assistant_recorded`, and from 9b `consultant_recorded`, `business_assistant_recorded`), and a live tier that sends licensed, labelled photos to the real model only on request (`pnpm ai:evaluate --live`; `identification_live`, top-three accuracy, confident errors and calibration).

## Customer app AI (Milestone 10b, ADR-037)

Customers use identification, the care assistant and worded compatibility on a linked shop’s credits, only when that shop has turned customer AI on, within a monthly cap per customer. The same pure rules decide what they see as in the shop. The model sees published knowledge and the customer’s own aquarium records, never shop data or documents. There is no health assistant for customers. Results are the customer’s alone; the shop sees only the cost in `ai_requests` (`channel = customer_app`).
