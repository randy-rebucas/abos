# CLAUDE.md

Guidance for Claude Code sessions in this repository.

## Start here

1. Read [docs/STATE.md](docs/STATE.md): milestone status, confirmed decisions, open decisions, environment facts, and the session log.
2. The product spec is [docs/spec/abos-spec.md](docs/spec/abos-spec.md), the owner's text, unedited. Where the architecture interprets it or fills a gap, see [docs/spec/spec-notes.md](docs/spec/spec-notes.md).
3. Architecture: [docs/architecture/](docs/architecture/) (overview, domain model, AI and safety, IoT and hardware, decisions, roadmap) and [docs/database/er-diagram.md](docs/database/er-diagram.md).

When the owner says "continue" or "next milestone", start the next milestone in STATE.md. Confirm the open decisions it needs before writing code. End every milestone with a report (what was built, files, tests run with results, known limits), an updated STATE.md (status, decisions, session log) and docs, and a commit with the attribution trailer.

Before ending any session that changed something, even a partial one, update STATE.md so the next session can resume from it.

## Non-negotiables

- ABOS is a separate codebase from AI FishCare. Do not copy code from `projects/ai-fishcare` (ADR-001).
- Tenant isolation is enforced twice: service queries filter on `tenant_id`, and PostgreSQL RLS filters again. Every table with `tenant_id` gets RLS policies in its migration. Never rely on frontend filtering (ADR-003).
- Permissions are checked by permission string, never by role name. Entitlements are enforced in the API, never only in clients.
- Stock ledgers (`inventory_movements`, `livestock_movements`) and `journal_entry_lines`, `audit_logs` and `outbox_events` are insert-only. Corrections are reversing entries. Balances are derived from movements in the same transaction (ADR-004).
- Every sale or order line references exactly one stock source. Quarantined, on-hold and sick livestock is never saleable.
- Mortality always reduces available livestock in the same transaction and records its cost impact.
- Money is integer minor units with a currency code. No floating-point money (ADR-007).
- Every change to tenant data writes an audit row and, where others react, an outbox event in the same transaction (ADR-005).
- AI never writes business data, issues refunds, starts payments or controls hardware. It creates proposals that a person confirms (ADR-010). Model output is validated with a schema before use.
- AI never gives a definitive diagnosis from photos and never authorizes medication. Missing knowledge stays missing; never invent species, care or treatment facts.
- No alert or automated action from a single unverified sensor reading. Device commands need a permission, stay within safety limits, and need acknowledgment.
- Customer-owned aquarium data is visible to a shop only through a share grant (ADR-008).
- Idempotency keys on payment, POS, inventory and device-command operations.
- No mock data in place of real features, and no faked sign-ins or credentials. An unconfigured provider returns `provider_not_configured`.

## Code conventions (to be confirmed in Milestone 1)

- pnpm + Turborepo monorepo, strict TypeScript, ESM.
- NestJS modules match the module map in docs/architecture/overview.md §3. Lint rules enforce module boundaries; no circular dependencies.
- Shared Zod schemas in `packages/contracts`; validate every request and every model output with them.
- Status columns are `text` with CHECK constraints. IDs are UUID v7.

## Environment cautions

- Windows reserves TCP 50000–50059 on this machine. Ports 3000, 3100, 3110, 4100, 5433, 55432, 56380, 56432, 56900, 51125 and 51126 belong to other projects. ABOS uses 57432 (Postgres), 57380 (Redis), 57900 (S3), 57125/57126 (Mailpit), 4200 (API), 3210 (web-admin).
- `python` is a Store stub on this machine; use `node -e` for scripts.
