# Project state

Where the build stands, so work can resume in any session. Update this file at the end of every session that changes anything.

- **Spec:** [spec/abos-spec.md](spec/abos-spec.md) (verbatim from the owner). Interpretations and gaps: [spec/spec-notes.md](spec/spec-notes.md).
- **Plan:** [architecture/roadmap.md](architecture/roadmap.md), milestone by milestone.
- **Last updated:** 2026-12-04, after Milestone 1 (platform foundation).

## Milestone status

| # | Milestone | Status |
|---|---|---|
| 0 | Architecture | Done (2026-12-04) |
| 1 | Platform foundation | Done (2026-12-04) |
| 2 | Subscriptions and catalog | **Next**: confirm D-3 (billing part) and D-10 first |
| 3–13 | See roadmap | Not started |

## Decisions confirmed

| Date | Decision |
|---|---|
| 2026-12-04 | ABOS is a new, fully separate repository. No code is taken from AI FishCare (ADR-001). |
| 2026-12-04 | Start with architecture documents before any code. |
| 2026-12-04 | Stack from the spec: Next.js, Expo, NestJS, PostgreSQL + pgvector, Redis/BullMQ, MQTT, S3-compatible storage (spec §5, final decision). |
| 2026-12-04 | D-1: authentication is built into the API (Argon2id passwords, short JWT access tokens, rotating refresh tokens, TOTP MFA with recovery codes). OIDC social sign-in comes later. |
| 2026-12-04 | D-2: Drizzle ORM with SQL migrations (ADR-013 accepted). |

## Open decisions

Each lists the recommended default. Confirm or change it before the milestone that needs it.

| ID | Question | Recommended | Needed by |
|---|---|---|---|
| D-3 | Payment gateway for sales and storefront, and subscription billing for ABOS itself | M2: plans and entitlements with manual invoicing from the control plane. Research PayMongo, Xendit, Maya and GCash (sales and recurring billing) before M4 | M2 / M4 |
| D-4 | BIR route: ABOS accredited as a POS/CAS, or each tenant registers its own machines; e-invoicing requirements | Ask a Philippine tax adviser before M4 | M4 |
| D-5 | Livestock mortality accounting: expense as loss (default) or absorb as normal loss, per tenant | Offer both, default expense; confirm with an accountant | M6 |
| D-6 | MQTT broker (EMQX or Mosquitto) and device credentials (password or client certificate) | EMQX with per-device passwords at first, certificates for commercial gateways | M12 |
| D-7 | AI providers: LLM, vision and embeddings | Choose in M8, behind the model gateway | M8 |
| D-8 | Species knowledge: data sources, licences, who reviews, and regulatory data (BFAR, CITES) | Decide before M6 | M6 |
| D-9 | Hosting and region (for example a Singapore region for Philippine latency) | Decide before the first deployment, by M13 at the latest | M13 |
| D-10 | Launch plans: names, PHP prices, features and limits per plan (spec §14) | Start from spec §14; plans are data the control plane can change | M2 |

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

## Milestone 1: platform foundation (2026-12-04)

Built:

- **Repository:** pnpm workspaces (hoisted), strict TypeScript ESM, Prettier, Vitest, dependency-cruiser boundaries (ADR-014). `apps/api` (NestJS 12), `apps/worker` (BullMQ), `apps/web-admin` (Next.js 16.5, Tailwind 4); `packages/contracts` (Zod schemas, error codes, permission registry, system roles), `packages/database` (Drizzle schema, migrations, RLS helpers, test reset), `packages/security` (derived tokens, AES-GCM secrets, recovery codes).
- **Local stack:** `infrastructure/docker/docker-compose.dev.yml`: Postgres 17 + pgvector (57432), Redis (57380), RustFS S3 (57900), Mailpit (57125, UI 57126). The init script creates the `abos_app` role (no BYPASSRLS) and the `abos_test` database.
- **Database:** 20 tables; migrations 0000 (schema), 0001 (RLS policies, grants, helper functions, guard triggers, SECURITY DEFINER functions for tenant creation, invitations and the outbox relay), 0002 (fix: branch visibility limited to the same tenant). Permissions and system roles sync from contracts on `pnpm db:migrate`.
- **Identity:** register (answers the same whether or not the email exists), email verification, sign-in, refresh with rotation and reuse detection, sign-out, password reset, TOTP MFA with recovery codes, sessions list and revoke (ADR-016, ADR-017).
- **Tenancy and access:** create business (ADR-018), branches, warehouses, invitations with email, members with branch scope, system and custom roles, owner protection, escalation guard, audit log reader.
- **Platform:** `/api/v1` with OpenAPI 3.1 generated from Zod (`docs/api/openapi.json`, checked by a test), error codes, Idempotency-Key interceptor, Redis rate limiting, outbox relay to BullMQ, and the worker sending verification, reset, invitation and "account exists" emails.
- **Web-admin:** sign-in, sign-up, verify email, forgot and reset password, accept invitation, onboarding (create business), app shell with business and branch switchers, dashboard, settings (business, branches, warehouses, members, roles, audit log), account (MFA set-up with QR, password, sessions), "not available yet" pages for later modules.

Checked:

- `pnpm test`: 78 tests pass (contracts 6, security 4, database 16, API 47, worker 5), against real Postgres, Redis and Mailpit.
- `pnpm typecheck` clean; `pnpm depcheck` no violations (103 modules); `pnpm --filter @abos/web-admin build` builds 18 routes.
- End-to-end smoke through the web origin: register, verification email arrives in Mailpit, verify, sign in with cookie, refresh through the proxy, create a business, invite, invitation email and preview, audit log.
- Browser check with Playwright (outside the repo): dashboard, members, roles, account MFA QR, a placeholder module, session survives a reload.
- Bug found and fixed: `app_branch_visible` returned true for an owner or all-branch member asking about a branch in another tenant (migration 0002, plus an RLS test and an API test).

Known limits:

- No ESLint yet; Prettier and dependency-cruiser only.
- No clean-up job for expired `idempotency_keys` or published `outbox_events` rows.
- No Playwright end-to-end suite in the repo; the browser check was run by hand.
- The Mermaid diagrams in docs have not been rendered to check them.
- The first page load makes a silent refresh that returns 401 when signed out; it shows in the browser console.
- Tests use Redis database 1 and the `abos_test` database; two test runs at the same time interfere with each other.
- Placeholder modules are not yet hidden by plan; plans, entitlements and the control plane come in Milestone 2.

## Environment facts (checked 2026-12-04)

- To run: see "Commands" in [../CLAUDE.md](../CLAUDE.md). Docker Desktop must be running.
- Windows 11; Node 24.22.1, pnpm 10.33.0, Docker 29.3.1.
- Windows reserves TCP 50000–50059 and 27339 on this machine. Ports 3000, 3100, 3110, 4100, 5433, 55432, 56380, 56432, 56900, 51125 and 51126 belong to other projects. ABOS uses 57xxx for infrastructure, 4200 for the API and 3210 for web-admin.

## Session log

| Date | Session | Result |
|---|---|---|
| 2026-12-04 | Set up the repo from the owner's prompt file (Desktop "# Aquatic Petshop Operating System (ABOS.md"); Milestone 0 architecture | Docs above; commit "Milestone 0: architecture" |
| 2026-12-04 | Milestone 1 platform foundation (D-1 and D-2 confirmed with the recommended defaults) | Code above, 78 tests pass; commit "Milestone 1: platform foundation" |
