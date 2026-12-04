# Project state

Where the build stands, so work can resume in any session. Update this file at the end of every session that changes anything.

- **Spec:** [spec/abos-spec.md](spec/abos-spec.md) (verbatim from the owner). Interpretations and gaps: [spec/spec-notes.md](spec/spec-notes.md).
- **Plan:** [architecture/roadmap.md](architecture/roadmap.md), milestone by milestone.
- **Last updated:** 2026-12-04, after Milestone 0 (architecture).

## Milestone status

| # | Milestone | Status |
|---|---|---|
| 0 | Architecture | Done (2026-12-04) |
| 1 | Platform foundation | **Next**: waiting on D-1 and D-2 |
| 2–13 | See roadmap | Not started |

## Decisions confirmed

| Date | Decision |
|---|---|
| 2026-12-04 | ABOS is a new, fully separate repository. No code is taken from AI FishCare (ADR-001). |
| 2026-12-04 | Start with architecture documents before any code. |
| 2026-12-04 | Stack from the spec: Next.js, Expo, NestJS, PostgreSQL + pgvector, Redis/BullMQ, MQTT, S3-compatible storage (spec §5, final decision). |

## Open decisions

Each lists the recommended default. Confirm or change it before the milestone that needs it.

| ID | Question | Recommended | Needed by |
|---|---|---|---|
| D-1 | Authentication: build in the API (Argon2 passwords, JWT access + rotating refresh tokens, TOTP MFA; OIDC social sign-in later), or use a hosted provider (Clerk, Auth0) or self-hosted Keycloak? | Build in the API: no per-user fees, full control of tenant context, and the spec's OAuth/OIDC need is met by acting as our own issuer and adding Google sign-in later | M1 |
| D-2 | Data access: Drizzle or Prisma? | Drizzle (ADR-013) | M1 |
| D-3 | Payment gateway for sales and storefront, and subscription billing for ABOS itself | Research in M4 (PayMongo, Xendit, Maya, GCash) and M2 (billing) | M2 / M4 |
| D-4 | BIR route: ABOS accredited as a POS/CAS, or each tenant registers its own machines; e-invoicing requirements | Ask a Philippine tax adviser before M4 | M4 |
| D-5 | Livestock mortality accounting: expense as loss (default) or absorb as normal loss, per tenant | Offer both, default expense; confirm with an accountant | M6 |
| D-6 | MQTT broker (EMQX or Mosquitto) and device credentials (password or client certificate) | EMQX with per-device passwords at first, certificates for commercial gateways | M12 |
| D-7 | AI providers: LLM, vision and embeddings | Choose in M8, behind the model gateway | M8 |
| D-8 | Species knowledge: data sources, licences, who reviews, and regulatory data (BFAR, CITES) | Decide before M6 | M6 |
| D-9 | Hosting and region (for example a Singapore region for Philippine latency) | Decide before the first deployment, by M13 at the latest | M13 |

## Milestone 0: architecture (2026-12-04)

Documents written:

- [architecture/overview.md](architecture/overview.md): system context, the six runtime units, module boundaries and dependency rules, request path with tenant context, data ownership, money and time, offline operation, AI, IoT, technology table.
- [architecture/domain-model.md](architecture/domain-model.md): two stock ledgers, sale lines, livestock lifecycle, mortality, livestock costing with the spec's guppy example worked both ways, breeding, receiving, tanks and thresholds, customer data ownership, services, invariants.
- [architecture/ai-and-safety.md](architecture/ai-and-safety.md): components, nine rules every AI feature follows, notes per feature, knowledge base, evaluation.
- [architecture/iot-and-hardware.md](architecture/iot-and-hardware.md): device pipeline, topics, identity, readings, confirmed alerts, commands, POS peripherals, BIR receipt requirements.
- [architecture/decisions.md](architecture/decisions.md): ADR-001 to ADR-014.
- [architecture/roadmap.md](architecture/roadmap.md): milestones 0–13 and the Milestone 1 scope.
- [database/er-diagram.md](database/er-diagram.md): logical model in five Mermaid diagrams plus outlines for later domains.
- [spec/spec-notes.md](spec/spec-notes.md): interpretations and 10 gaps in the spec.

No code yet. Nothing was run or tested. The Mermaid diagrams have not been rendered to check them.

## Environment facts (checked 2026-12-04)

- Windows 11; Node 24.22.1, pnpm 10.33.0, Docker 29.3.1.
- Windows reserves TCP 50000–50059 and 27339 on this machine. Ports 3000, 3100, 3110, 4100, 5433, 55432, 56380, 56432, 56900, 51125 and 51126 belong to other projects. ABOS uses 57xxx for infrastructure, 4200 for the API and 3210 for web-admin.

## Session log

| Date | Session | Result |
|---|---|---|
| 2026-12-04 | Set up the repo from the owner's prompt file (Desktop "# Aquatic Petshop Operating System (ABOS.md"); Milestone 0 architecture | Docs above; commit "Milestone 0: architecture" |
