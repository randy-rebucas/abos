# Architecture overview

How ABOS is put together, and why. The product scope is in [../spec/abos-spec.md](../spec/abos-spec.md). The decisions behind this page are in [decisions.md](decisions.md), and the database is in [../database/er-diagram.md](../database/er-diagram.md).

## 1. System context

```mermaid
flowchart LR
  subgraph People
    staff[Business staff<br/>owner, cashier, technician, breeder]
    cust[Customers and wholesale buyers]
    padmin[Platform administrators]
  end
  subgraph Clients
    webadmin[web-admin<br/>Next.js]
    store[web-storefront<br/>Next.js]
    mstaff[mobile-staff<br/>Expo]
    mcust[mobile-customer<br/>Expo]
    bridge[hardware-bridge<br/>local agent at the till]
    devices[Aquarium devices<br/>ESP32, gateways]
  end
  subgraph ABOS cloud
    api[api<br/>NestJS modular monolith]
    worker[worker<br/>BullMQ jobs]
    gw[device-gateway<br/>MQTT ingest]
    control[control plane<br/>platform admin in web-admin]
  end
  subgraph Data
    pg[(PostgreSQL + pgvector)]
    redis[(Redis)]
    s3[(S3-compatible storage)]
    mqtt[[MQTT broker]]
  end
  subgraph External
    llm[LLM and vision providers]
    pay[Payment gateways<br/>GCash, Maya, cards]
    bill[Subscription billing]
    notify[Email, SMS, push]
  end

  staff --> webadmin & mstaff
  cust --> store & mcust
  padmin --> control
  webadmin <--> bridge
  webadmin & store & mstaff & mcust & control --> api
  devices --> mqtt --> gw
  api --> pg & redis & s3
  worker --> pg & redis & s3 & llm & notify
  gw --> pg & redis
  api --> pay & bill
```

## 2. Deployable units

The spec asks for a modular monolith with separately deployable workers and AI services, and no premature microservices (spec §5). ABOS has six runtime processes. Everything else is a module inside one of them.

| Unit | What runs there | Why it is separate |
|---|---|---|
| `apps/api` | Every HTTP route and every business module | One process keeps transactions local, which the ledgers need |
| `apps/worker` | Queued jobs: AI calls, embeddings, notifications, reports, telemetry rollups, scheduled maintenance | Slow and retryable work stays out of request latency |
| `apps/device-gateway` | Answers EMQX's login and topic checks; MQTT subscriber that validates readings and stores them through the same database function as HTTP ingest, which raises confirmed alerts | Telemetry has a different load profile and must keep running if the API is redeployed |
| `apps/web-admin` | Business back office, POS screen, and the platform control plane (behind platform roles) | One Next.js app; the control plane is a route group, not a separate site, until scale says otherwise (ADR-006) |
| `apps/web-storefront` | Public per-tenant storefronts | Public, cacheable and SEO-facing, so it is kept apart from the authenticated back office |
| `apps/mobile-staff`, `apps/mobile-customer` | Expo apps | Store releases and offline capture |

The spec's `services/` folder (ai-orchestrator, vision-service, knowledge-service, telemetry-service, notification-service, analytics-service) starts as modules inside `api` and `worker`. A module moves to its own process only when a measured need appears, such as GPU inference or independent scaling (ADR-002). Its boundary is drawn now so that a later move is mechanical.

## 3. Modules and boundaries

Each business module owns its tables and exposes a TypeScript service interface plus domain events. No module reads another module's tables directly; it calls that module's service or reacts to its events.

```mermaid
flowchart TB
  subgraph Platform
    identity[identity<br/>users, sessions, MFA]
    tenancy[tenancy<br/>tenants, branches, warehouses, memberships]
    access[access<br/>roles, permissions]
    billing[subscriptions<br/>plans, entitlements, usage]
    audit[audit]
  end
  subgraph Business
    catalog[catalog<br/>products, variants, barcodes]
    inventory[inventory<br/>product stock ledger]
    procurement[procurement<br/>suppliers, POs, receiving]
    pos[pos<br/>sales, payments, cash sessions, receipts]
    crm[crm<br/>customers, loyalty]
    finance[finance<br/>journal, AR/AP, expenses]
    commerce[commerce<br/>storefront, orders, delivery zones, PayMongo]
    services[services<br/>client aquariums, quotations, jobs, contracts, bills]
  end
  subgraph Aquatic
    knowledge[knowledge<br/>global species, documents, retrieval]
    livestock[livestock<br/>batches, livestock ledger, mortality, quarantine]
    tanks[tanks<br/>tanks, water readings, maintenance]
    health[health<br/>assessments, treatments]
    breeding[breeding<br/>pairs, events, fry batches]
  end
  subgraph Intelligence
    ai[ai<br/>runner, credits, request log, proposals, evals]
    analytics[analytics<br/>controlled read models]
  end
  iot[iot<br/>devices, telemetry, commands]
  custapp[customer-app<br/>owned aquariums, links, shares, reminders]

  pos --> inventory & livestock & crm & finance
  procurement --> inventory & livestock & finance
  pos -. hands over orders .-> commerce
  breeding --> livestock
  livestock --> tanks & knowledge
  health --> livestock & tanks & knowledge
  services --> crm & inventory & finance
  services -. water profiles .-> knowledge
  pos -. charges bills .-> services
  iot -. ranges through SQL .-> tanks
  custapp -. species search .-> knowledge
  knowledge -. search embeddings .-> ai
  ai --> analytics
  ai -. confirmed proposals only .-> procurement
```

Rules:

- **Dependencies point one way.** Platform modules depend on nothing above them. Business and Aquatic modules depend on Platform. Intelligence depends on everything but owns no business data. A lint rule (`eslint-plugin-boundaries` or dependency-cruiser) fails the build on a cycle or a forbidden import.
- **Ledgers have a single writer.** Only `inventory` writes `inventory_movements` and only `livestock` writes `livestock_movements`. POS, procurement, services and breeding call those modules' services inside the same database transaction (ADR-004). Commerce writes no ledger: an online order holds stock until the till hands it over in a sale (ADR-039).
- **AI proposes and people approve.** The `ai` module never calls a write service directly. It produces a proposal record that a person with the permission confirms; confirming calls the owning module's service with that person's permission (spec §13, ADR-010, ADR-032). No business module imports `ai`; `knowledge` uses its runner for search embeddings.
- **Customer data stands apart.** `customer-app` owns rows keyed by the customer (`owner_user_id`, no tenant). A shop reads one only through a share grant, checked by the database and logged for the customer; nothing imports the module (ADR-008, ADR-036). Customer AI runs on a linked shop’s credits through its own runner, and a customer reads a shop’s sales only through a consented CRM link (ADR-037).
- **Services bill through the till.** `services` takes materials out through the inventory ledger and posts their cost through finance; a finished job becomes a bill that the POS charges, so the invoice, VAT and journals are the POS’s. The POS uses only `services/bills.ts`, and nothing else depends on `services` (ADR-038).
- **Events go through an outbox.** Domain events are written to an `outbox_events` table in the same transaction as the change, and a relay publishes them to BullMQ. Notifications, analytics, AI indexing and webhooks consume them. A lost publish never loses an event (ADR-005).

## 4. Request path and tenant context

```mermaid
sequenceDiagram
  participant C as Client
  participant A as api
  participant P as PostgreSQL
  C->>A: request + access token + X-Tenant-Id (+ X-Branch-Id)
  A->>A: verify token, load membership for tenant
  A->>A: check permission (e.g. livestock.mortality.record)
  A->>A: check entitlement (plan feature + usage limit)
  A->>P: BEGIN; SET LOCAL app.user_id, app.tenant_id, app.branch_ids
  A->>P: module service queries (RLS filters every row)
  A->>P: ledger rows, audit row, outbox row
  A->>P: COMMIT
  A-->>C: response
```

- Tenant isolation is enforced twice: every service query filters by `tenant_id`, and PostgreSQL Row-Level Security filters again using the transaction-local settings. The application connects as a role without `BYPASSRLS` (ADR-003).
- Branch scoping is a second RLS dimension: staff limited to some branches see only those branches' stock, sales and tanks.
- Permissions are granular strings (`pos.sale.create`, `livestock.mortality.record`, `finance.journal.post`). Roles are tenant-editable bundles of permissions. Code checks permissions, never role names (spec §2).
- Entitlements are resolved server-side from the tenant's plan, add-ons and overrides (spec §6). A client hides what the plan lacks, but only the API decides.

## 5. Data ownership

| Kind of data | Owner | Isolation |
|---|---|---|
| Platform (plans, platform users, feature flags) | Control plane | Platform roles only |
| Global aquatic knowledge (species, care profiles, compatibility rules, diseases, sources) | Platform curators | Readable by all tenants; written only by platform knowledge roles; versioned |
| Tenant business data (everything with `tenant_id`) | The tenant | RLS on `tenant_id`, plus branch scoping |
| Customer-owned data (a customer's own aquariums, readings and livestock in the customer app) | The customer | Private to the customer; a tenant sees it only through a revocable share grant (ADR-008) |
| Telemetry | The tenant, or the customer who owns the device | Time-partitioned; separate retention (spec §7) |

## 6. Money, quantities and time

- Money is stored as integer minor units (`bigint` centavos) with an ISO 4217 currency code on the row. No floating-point money anywhere.
- Each tenant has a base currency (PHP at launch). Multi-currency sales store the transaction currency, the rate used, and the base-currency amount (spec §3.1).
- Livestock quantities are integers (head count). Plants, coral frags and bulk items may be sold by count, by length or by weight, so stock units are declared per product and per species listing.
- Timestamps are `timestamptz` in UTC. Each branch has a time zone for business days, cash sessions and Z-readings.

## 7. Offline operation

POS and staff mobile must keep working without a connection (spec §3.1, §11).

- Offline writes are queued on the device with client-generated UUIDs as idempotency keys. The server applies each one at most once.
- Receipt numbers are allocated to each terminal in advance as numbered blocks, so offline sales stay sequential and unique (needed for BIR, ADR-012).
- An offline sale of livestock can oversell a batch that sold out elsewhere. The server never rejects a sale that already happened. It records it, posts a negative-availability exception, and puts it in a reconciliation queue for the branch manager.
- Mobile field captures (water readings, mortality, service reports with photos) sync with per-record conflict rules: readings and photos only append; edits to the same record use last-writer-wins with the earlier value kept in the audit log.

## 8. AI layer

Detail is in [ai-and-safety.md](ai-and-safety.md). In short:

- One model gateway (`packages/ai-sdk` plus the `ai` module) chooses providers (Anthropic Claude for language and vision, Voyage AI for embeddings; D-7), checks the business's monthly AI credits (plan limit `ai_credits`) before each call, and records every request with its cost in the insert-only `ai_requests`.
- The compatibility checker is a rule engine in `packages/contracts`, shared by every client; it calls no model.
- Retrieval is tenant-scoped: global knowledge plus the tenant's own documents, never another tenant's.
- The business assistant answers through a fixed set of analytics tools over read models, never free-form SQL (spec §4.6).
- Health and identification outputs are hedged, cite sources, and never authorize medication (spec §3.5, §4.5).

## 9. IoT and POS hardware

Detail is in [iot-and-hardware.md](iot-and-hardware.md). In short:

- Devices publish to EMQX with per-device credentials that the `device-gateway` checks. Readings are validated, written to partitioned telemetry tables with hourly and daily rollups, and raise alerts only when confirmed (spec §12: never act on a single unverified reading). Built in Milestone 12a (ADR-041).
- Device commands go out only after a permission check, within hardware safety limits, with acknowledgment and a manual override. AI cannot issue them.
- POS peripherals use browser APIs (WebUSB, WebSerial, WebHID, keyboard-wedge scanners) where Chrome supports them. A small local `hardware-bridge` agent covers printers and cash drawers the browser cannot reach (ADR-011).

## 10. Technology

| Concern | Choice | Status |
|---|---|---|
| Language | TypeScript, strict, ESM | Decided (spec) |
| Monorepo | pnpm workspaces, hoisted, dependency-cruiser boundaries | Decided (ADR-014) |
| API | NestJS, REST, OpenAPI 3.1, SSE for live updates | Decided (spec) |
| Web | Next.js (App Router), React, Tailwind; web-admin uses shadcn/ui (Radix) | Decided (spec; shadcn/ui asked by the owner 2026-12-06) |
| Mobile | Expo (React Native) | Decided (spec) |
| Database | PostgreSQL 17 + pgvector, RLS | Decided (spec) |
| Data access | Drizzle ORM + SQL migrations | Decided (ADR-013) |
| Validation | Zod schemas in `packages/contracts`, shared by API and clients | Decided |
| Jobs | BullMQ on Redis | Decided (spec) |
| IoT | EMQX 5, logins and topics checked by the device gateway over HTTP | Decided (D-6, ADR-041) |
| Object storage | S3-compatible (MinIO or RustFS locally) | Decided (spec) |
| Auth | Built into the API: Argon2id, JWT + rotating refresh tokens, TOTP MFA; OIDC sign-in later | Decided (D-1, ADR-017) |
| Tests | Vitest, Supertest against a real database; Playwright later | Decided |
