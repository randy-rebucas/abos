# Architecture decision records

Each record says what was decided, why, and what it costs. **Accepted** records are binding. **Proposed** records are the recommended default until the owner confirms them; the matching open decision is listed in [../STATE.md](../STATE.md).

---

## ADR-001: Separate repository, no code from AI FishCare

**Status:** Accepted (owner, 2026-12-04)

ABOS overlaps with the AI FishCare project (species knowledge, scanner, health assistant, tanks, batches, tenancy). The owner chose to build ABOS as its own repository from scratch, with no code copied from FishCare.

**Consequences:** ABOS has its own schema, packages and conventions designed for a business-operations product from the start. Lessons can still inform the design, but not code. Shared knowledge data between the two products, if ever wanted, would go through a licensed export, not a shared database.

---

## ADR-002: Modular monolith with separate worker and device gateway

**Status:** Accepted (spec §5)

One NestJS API process holds every business module. Background jobs run in a worker, and MQTT ingest runs in a device gateway. The spec's `services/` (ai-orchestrator, vision, knowledge, telemetry, notification, analytics) start as modules with clear interfaces inside `api` and `worker`.

**Why:** the ledgers need local transactions across POS, inventory, livestock and finance. A small team cannot run a dozen services well.

**Consequences:** module boundaries are enforced by lint rules instead of the network. A module is extracted only for a measured reason (GPU inference, independent scaling, a separate release cadence).

---

## ADR-003: Shared database, `tenant_id` on every row, RLS enforced

**Status:** Accepted (spec §6)

All tenants share one PostgreSQL database. Every tenant-owned table has `tenant_id`, and RLS policies use transaction-local settings (`app.tenant_id`, `app.user_id`, `app.branch_ids`) set at the start of each request's transaction. The application role has no `BYPASSRLS`; migrations run as a separate owner role. Composite foreign keys on `(tenant_id, id)` stop a row from referencing another tenant's row.

**Consequences:** every query runs inside a tenant transaction helper. A test fails if any table with `tenant_id` lacks RLS. An Enterprise "dedicated infrastructure" option (spec §14) means a separate database with the same schema, not a different code path.

---

## ADR-004: Two append-only stock ledgers

**Status:** Accepted

Products and livestock each have their own movement ledger with a cached balance table maintained in the same transaction. Only the owning module writes its ledger. See [domain-model.md](domain-model.md) §1.

**Why:** livestock needs species, tank, health status, mortality and parentage, which products never have. Movements are never edited, which gives the traceability the spec asks for (spec §7: "Use immutable movement records").

**Consequences:** reports that span both (total inventory value) read both ledgers through the analytics module.

---

## ADR-005: Transactional outbox for domain events

**Status:** Accepted

Domain events are inserted into `outbox_events` in the same transaction as the change. A relay publishes them to BullMQ and marks them sent. Consumers are idempotent.

**Why:** the spec asks for an event-driven internal architecture (spec §5). Publishing straight to Redis after commit can lose events; publishing before commit can announce changes that rolled back.

---

## ADR-006: Control plane as a protected area of web-admin, separate API surface

**Status:** Proposed

Platform administration (spec §15) is a route group in `web-admin` that needs a platform role and MFA, backed by `/api/v1/platform/*` routes. Tenant administrators never get platform permissions, and platform staff reach tenant data only through audited, time-limited support access.

**Why:** one web app is less to deploy at first. The API surface and permissions are separate from day one, so moving the UI to its own app later changes no API.

---

## ADR-007: Money in integer minor units, with currency on every amount

**Status:** Accepted

Amounts are `bigint` minor units plus an ISO 4217 code. Foreign-currency transactions store the rate and the base-currency amount. Rounding happens once, at defined points (line total, tax, document total), with rules tested.

---

## ADR-008: Customers own their app data; shops see it through share grants

**Status:** Proposed

Customer app accounts are platform-level identities that can relate to many shops. Aquariums, readings and livestock a customer records in the app belong to the customer, not to a tenant. A shop sees them only after the customer accepts a share grant, which the customer can revoke (spec §11). A tenant's CRM `customers` row is tenant data and can be linked to a customer account with the customer's consent.

**Why:** the spec requires customer aquarium data to stay private unless explicitly shared, and a customer may buy from several shops.

**Consequences:** two RLS paths (tenant and customer owner), and a consent record for every share.

---

## ADR-009: Global knowledge, tenant-scoped everything else

**Status:** Accepted (spec §7)

Species, taxonomy, care profiles, water ranges, compatibility data, diseases and sources are global tables without `tenant_id`, written only by platform knowledge roles and versioned. Tenants extend them with tenant-scoped listings (their names, prices, notes) and their own documents.

---

## ADR-010: AI proposes, people commit

**Status:** Accepted (spec §13)

AI features use read-only tools. Any change the AI suggests (a purchase order draft, a stock adjustment, a shopping list turned into a sale) is stored as an `ai_proposal` that a person with the matching permission confirms through the normal module service. AI never controls hardware, issues refunds, changes inventory or starts payments.

---

## ADR-011: Browser hardware APIs first, local bridge where needed

**Status:** Proposed

The POS uses keyboard-wedge scanners, WebUSB, WebSerial and WebHID where Chrome supports them. A small local `hardware-bridge` agent on `127.0.0.1`, paired once with the POS, handles what the browser cannot reach (spec §12).

---

## ADR-012: BIR compliance is a first-class POS requirement

**Status:** Proposed (needs a tax adviser, open decision D-4)

Because ABOS launches in the Philippines, the POS design includes BIR invoice rules from Phase 2: per-terminal sequential numbering that never resets, pre-allocated blocks for offline sales, VAT breakdowns, senior citizen and PWD discounts, X- and Z-readings, an accumulated grand total and an electronic journal. Tax rules are data (per jurisdiction), so other countries can be added later (spec §18, Phase 7).

---

## ADR-013: Drizzle ORM with SQL migrations

**Status:** Proposed (open decision D-2)

Drizzle keeps queries close to SQL, works inside an explicit transaction with `SET LOCAL` for RLS, and lets migrations hold hand-written SQL for policies, triggers, partitions and grants. Prisma is the alternative; its RLS support is a workaround through extensions and its migrations handle custom SQL less naturally.

---

## ADR-014: Monorepo with pnpm and Turborepo

**Status:** Proposed

Layout follows spec §16, with `apps/`, `packages/` and `infrastructure/`. The spec's `services/` folder is not created until a module is extracted (ADR-002). Turborepo caches builds and tests per package.
