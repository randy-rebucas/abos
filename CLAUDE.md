# CLAUDE.md

Guidance for Claude Code sessions in this repository.

## Start here

1. Read [docs/STATE.md](docs/STATE.md): milestone status, confirmed decisions, open decisions, environment facts, and the session log.
2. The product spec is [docs/spec/abos-spec.md](docs/spec/abos-spec.md), the owner's text, unedited. Where the architecture interprets it or fills a gap, see [docs/spec/spec-notes.md](docs/spec/spec-notes.md).
3. Architecture: [docs/architecture/](docs/architecture/) (overview, domain model, AI and safety, IoT and hardware, decisions, roadmap) and [docs/database/er-diagram.md](docs/database/er-diagram.md).

When the owner says "continue" or "next milestone", start the next milestone in STATE.md. Confirm the open decisions it needs before writing code. End every milestone with a report (what was built, files, tests run with results, known limits), an updated STATE.md (status, decisions, session log) and docs, and a commit with the attribution trailer.

Before ending any session that changed something, even a partial one, update STATE.md so the next session can resume from it.

## Commands

```bash
pnpm db:up              # Docker: Postgres 57432, Redis 57380, S3 (RustFS) 57900, Mailpit SMTP 57125 / UI http://127.0.0.1:57126, EMQX MQTT 57883 / dashboard http://127.0.0.1:57818
cp .env.example .env    # first time only (development defaults)
pnpm install
pnpm build:packages     # required before apps or tests use workspace packages
pnpm db:migrate         # migrations + sync of permissions and system roles from @abos/contracts
pnpm db:reset --yes     # development only: wipe the local database and migrate again (then run first-run setup)
pnpm db:generate        # drizzle-kit, after editing packages/database/src/schema.ts
pnpm test               # all suites; resets the abos_test database and Redis db 1
pnpm typecheck
pnpm depcheck           # module boundary rules (.dependency-cruiser.cjs)
pnpm dev:api            # http://127.0.0.1:4200/api/v1  (OpenAPI: /api/v1/openapi.json)
pnpm dev:worker         # outbox relay + email delivery (to Mailpit in development)
pnpm dev:web            # http://localhost:3210 (proxies /api/v1 to the API)
pnpm dev:storefront     # public shop at http://localhost:3220/<slug> (proxies /api/v1 to the API)
pnpm dev:gateway        # device gateway: EMQX login/topic hooks on 57710 and the MQTT telemetry subscriber (EMQX denies every device while it is down)
pnpm --filter @abos/device-gateway build && node --env-file=.env apps/device-gateway/dist/simulate.js --tenant <id> --device <id> --secret <secret> --set temperature=25 [--drift temperature=0.4] [--every 10] [--count 20] [--http http://127.0.0.1:4200/api/v1]   # development readings with a real credential
pnpm --filter @abos/api openapi   # regenerate docs/api/openapi.json (a test checks it is current)
# First-run setup: web /setup creates the first super admin (platform_admin) with the setup code the API
# prints at start-up (SETUP_TOKEN in production); it must confirm its email and turn on MFA for /platform.
pnpm ai:evaluate [--record] [--live]  # AI evaluation suites in evals/ (--record stores the run for /platform/ai, needs DATABASE_OWNER_URL; --live sends evals/photos to the real model, needs ANTHROPIC_API_KEY and costs money)
pnpm platform:grant <email> <platform_admin|support|billing|knowledge|revoke>   # control plane staff (web: /platform, needs MFA)
pnpm --filter @abos/hardware-bridge build && node apps/hardware-bridge/dist/main.js [--no-tray] [--pair]   # till hardware bridge, 127.0.0.1:57700
pnpm --filter @abos/mobile-customer start         # customer app (Expo); EXPO_PUBLIC_API_URL points it at the API (Android emulator: http://10.0.2.2:4200/api/v1)
pnpm --filter @abos/mobile-customer bundle:check  # Metro bundle check (expo export, Android), no device needed
pnpm --filter @abos/mobile-staff start            # technician app (Expo, offline jobs and sync); same EXPO_PUBLIC_API_URL
pnpm --filter @abos/mobile-staff bundle:check     # Metro bundle check for the staff app
```

Product images go to S3 (RustFS in development); the `S3_*` variables are in `.env.example`, and the bucket is created on first use outside production.

POS pricing is pure code in `packages/contracts/src/pos-pricing.ts` (namespace `pricing`), shared by the API and the offline till; change it there only (ADR-023).

Livestock stock moves only through `app_post_livestock()` (via `LivestockLedger` in `apps/api/src/livestock/common.ts`); batch value is a cost pool and the mortality policy is per tenant (ADR-027). Its ten arguments end with the source document line and the destination tank; every source type checks its document and permission there. Livestock is sold only from saleable batches (FIFO by default) and never restocked on return (ADR-029). Species knowledge is published as versions by platform knowledge staff, with a citation per fact (ADR-028).

Water safe ranges are never global: species ∩ the tank's published water profile, or the tank's override; without knowledge there is no reference range (ADR-030). A treatment dose from stock posts through both ledgers (`treatment_use` out of inventory, `treatment_cost` into the batch cost pool); ABOS never suggests medication or doses.

Breeding (ADR-031): broodstock is a livestock batch status, never saleable. Eggs and fry are fry batches outside the livestock ledger; their count and cost pool change only through insert-only `fry_batch_entries` (posted by `FryLedger` in `apps/api/src/breeding/common.ts`, checked by the `app_fry_entry` trigger), and their value sits in 1230 `breeding_wip`. A release takes round(pool × heads ÷ count), the same formula in SQL and `poolShare`.

AI (ADR-032): every model call goes through `packages/ai-sdk` (`ModelGateway`; no key gives `provider_not_configured`) and `AiRunner` in `apps/api/src/ai/runner.ts`: `clearIn` checks the switches, plan feature and monthly `ai_credits` in one transaction, the call runs outside any transaction, and `recordIn` logs it in the insert-only `ai_requests`. AI changes business data only through `ai_proposals`: a proposal kind in `PROPOSAL_KINDS` names the owning action's permission, plan feature and request schema, and confirming calls that module's service (add a case in `ProposalsService.confirm` and in the `app_guard_ai_proposal` trigger). The compatibility checker is pure rules in `packages/contracts/src/compatibility.ts`; evaluation suites live in `evals/` and run in `pnpm test` and `pnpm ai:evaluate [--record]`. API tests get a fake gateway through `startHarness({}, { aiGateway })` and never reach a real provider. `fakeGateway(embeddings, new FakeLanguage())` in `apps/api/test/fake-ai.ts` scripts model answers.

Identification (ADR-033): photos are re-encoded without metadata by `encodePhoto` (`apps/api/src/common/photos.ts`) before storage or any model call; `ai_photos` expire (24 h unused, 90 days used) and the worker deletes them. What people see from a model answer is decided by pure code in `packages/contracts/src/identification.ts` (`finalizeIdentification`, `explanationProblems`): species facts only from published knowledge, several candidates unless one clearly leads, no health or medication text, and an explanation can never change the rules' verdict. Change those rules there and in the recorded suites in `evals/`. Identification and explanations live in `apps/api/src/livestock/`, which may import only `ai/runner.ts` from `ai`.

Assistants (ADR-034): care and health assistants are private threads (`ai_conversations`, append-only `ai_messages`; RLS shows a thread only to its author) in `apps/api/src/assistants/`, which nothing imports. The model sees numbered sources (K knowledge, R records the person may read, P photos, Q1 the question); what people see is decided by pure code in `packages/contracts/src/assistants.ts` (`finalizeCareAnswer`, `finalizeHealthAssessment`, `escalationFloor`, `observationProposal`): every statement cites a real source, no medication, dose or definitive text, escalation never below what the records require. The health assistant may only propose `health_observation.record`. Threads expire 180 days after their last message; deletion and the worker purge go through `app_ai_conversation_delete` / `app_ai_conversations_purge`, which also expire the photos.

Consultant and business assistant (ADR-035): more thread kinds in `apps/api/src/assistants/`. The consultant sees the catalog (C products with branch price and stock, L species listings) and returns lines that name a source; `finalizeConsultantPlan` (`packages/contracts/src/consultant.ts`) computes every price, total, stock status and budget difference, never the model, and the compatibility rules run on the planned stocking (`compatibilityIn` in `livestock/compatibility.ts`, the one livestock file assistants may import). The shopping list goes to the till only as a browser draft cart (`apps/web-admin/src/lib/pos-draft.ts`) that the till prices again. The business assistant's fixed read-only tools are in `assistants/analytics.ts` and `BUSINESS_TOOLS` (each with its permissions and plan features, offered only when the person has them); a planner call picks tools, `validateToolCalls` checks them, and `finalizeBusinessAnswer` drops any statement with a figure not in the results it cites.

Customer app (ADR-036): customers are ordinary `users`; their aquariums and everything under them (`customer_*`, `user_notifications`, `push_devices`) are keyed by `owner_user_id` with owner-only RLS and no tenant. Customer routes are `/me/…` in `apps/api/src/customer-app/` and run in `CustomerScope.run` (`withUser`; `{ verified: true }` for linking and sharing), auditing with a null tenant; nothing imports the module. A shop reads a shared aquarium only through `app_aquarium_shared` (an active grant on an active link, `customer_aquariums.read`, the plan feature, a real membership; platform support is excluded), and every read writes `aquarium_share_reads`. Reminder schedules use `nextReminderDue` in `packages/contracts/src/customer-app.ts` (the API and the worker share it); the worker fires them through definer functions that refuse user contexts. Push is Expo only when `PUSH_PROVIDER=expo`; otherwise notifications stay in the in-app inbox. `apps/mobile-customer` (Expo SDK 58, expo-router) imports only `@abos/contracts`; its pure helpers in `src/lib/` are tested with vitest.

Customer AI and history (ADR-037): a shop's CRM record is tied to an app customer only through `customer_crm_links`, written by `app_crm_link_propose` / `app_crm_link_decide` / `app_crm_link_end` (the customer consents); accepting gives a member code (`memberCode` in `packages/contracts/src/customer-shop.ts`) that the till's customer search finds with `app_customer_by_member_code`. Customers read purchases and loyalty only through `app_my_purchases`, `app_my_purchase` and `app_my_loyalty`, never the shop's tables. Customer AI (identification, care assistant, worded compatibility) runs through `CustomerAiRunner` (`apps/api/src/customer-app/ai-runner.ts`): `app_customer_ai_access` checks the caller's own active link, the shop's `ai_enabled`, plan feature, credits and per-customer cap; `app_customer_ai_record` logs the call in the shop's `ai_requests` with `channel = 'customer_app'`. Results live in owner-only `customer_ai_*` tables the shop cannot read; the worker's existing photo and thread purges cover them. The model sees published knowledge and the customer's own records only.

Aquarium services (ADR-038): `apps/api/src/services/` (plan feature `services`; `services.read`, `services.manage`, `services.perform` for a technician's assigned jobs). Request → quotation (catalog lines, branch price) → job with technicians → work record → `service_reports` snapshot → `service_bills` waiting at the till. The staff app (`apps/mobile-staff`) downloads `GET /technician/jobs` and sends `POST /technician/sync`: each record once per client UUID (`service_work_records`); a record for a job that is cancelled, completed or reassigned becomes a `job_changed` row in `service_sync_issues`; a material the stock location cannot cover stays `shortfall` with a `stock_shortfall` issue. Materials leave stock as `service_use` movements with source `service_job` inside a nested `tx.transaction` (a failed statement outside one fails the whole transaction at commit), and `postServiceMaterial` journals their cost when used. The POS charges a bill whole: sale lines with `serviceBillLineId` move no stock, `app_service_bill_charge` checks every line and the customer, a void reopens the bill, and returns never restock them; the POS imports only `services/bills.ts`. Contracts are run by the worker through `app_service_contracts_run` (visits 14 days ahead, monthly fee bills). Customers use `/me/...` routes in `customer-app/services.ts` over `app_my_service*` functions (needs an active CRM link). PATCH schemas built from fields with defaults use `withoutDefaults` (zod 4 applies defaults inside `.partial()`).

Commerce (ADR-039): `apps/api/src/commerce/` (plan feature `ecommerce`; `storefront.manage`, `orders.read`, `orders.manage`) writes no ledger and imports no business module; the POS imports only `commerce/till.ts`. The public storefront (`apps/web-storefront`) reads `/store/:slug` routes through definer functions (`app_store_*`); the cart lives in the browser and the API prices it again. Orders are placed only through `app_order_checkout` (verified email, client UUID) and hold their stock while open (`app_order_reserved`), but stock, invoice, VAT and journals happen only when the till hands the order over: sale lines with `orderItemId` must match the order, the `online` tender must equal what was paid online (account 1105), and `app_order_handover` moves the order on (a void reopens it). Each shop connects its own PayMongo account (`packages/payments`, keys encrypted with `GATEWAY_ENCRYPTION_KEY`); a webhook (`/webhooks/paymongo/:tenantId`, HMAC over the raw body) only triggers a re-read of the checkout with the shop's key, and `app_order_payment_result` records it (a late payment becomes `refund_due`). The worker expires orders after checking their checkouts. API tests use `FakePayments` (`apps/api/test/fake-payments.ts`) through `startHarness({}, { payments })`; the default gateway never reaches the network. Courier zones never carry live animals, and individually tracked listings are not published online.

Wholesale and app ordering (ADR-040): buyers are `wholesale_buyers` rows (invited by email with `wholesale_buyers.manage`, accepted on the storefront's `/invite/:token` by a verified account with that email through `app_buyer_invitation_decide`; the token is re-derived by the worker, purpose `buyer_invitation`), not CRM links. Public store routes read the signed-in viewer through `StoreScope.viewer`; `wholesale=true` gives price-list tiers (`wholesaleUnitPrice` in `packages/contracts/src/commerce.ts`) only to a buyer. A wholesale order is placed for the business as `submitted` and holds stock; `app_order_confirm` (via `POST /orders/:id/confirm`) may only lower quantities (`confirmableQuantities`; `ordered_quantity` keeps the request), recomputes totals and checks credit for payment mode `account` (`app_order_credit_available`: limit less balance less open account orders). At the till an account order must be paid by one `account` tender equal to its total. The customer app places orders with `channel: 'app'`; PayMongo returns to the storefront's `/app-return/:orderId`, which opens `abos-customer://shop-order/:id`, and the app re-reads the checkout. The worker pushes non-reminder notifications through `app_notifications_push_claim`. Storefront paths are reserved slugs (`RESERVED_SLUGS`).

IoT sensing (ADR-041): `apps/api/src/iot/` (plan feature `iot`, limit `devices`; `iot.read`, `iot.manage`, `iot.calibrate`, `iot.alerts.manage`) imports only `common`, and nothing imports it. EMQX (dev config `infrastructure/docker/emqx/base.hocon`, whose hook secret must equal `MQTT_HOOK_SECRET`) asks `apps/device-gateway` over HTTP for every login and publish/subscribe: a device signs in with its id as username and client id and may only publish its own `abos/{tenant}/devices/{id}/telemetry|status`. Every reading, from MQTT or `POST /devices/:id/telemetry` (Basic auth), goes through `normalizeTelemetry` (`packages/contracts/src/iot.ts`: metrics, unit conversion, physical range, clock skew, age) and then `app_device_ingest`, which applies calibration, files it under the tank the device was on at measurement time, judges it with `app_tank_water_range` (must match the API's `tankRanges`; a test compares them) or `tank_sensor_limits`, writes the monthly partition and the hourly/daily rollups, and opens an alert only when confirmed (consecutive readings, a second sensor, or a water test; fresh readings only). `device_telemetry` is partitioned and lives only in custom SQL; the worker creates partitions ahead, applies retention and opens `no_data` alerts (`app_iot_freshness`). Secrets are `hashToken` hashes the app role cannot read. Commands and automation (12b) are not built.

Entitlements: a tenant route that belongs to a plan feature passes `{ feature: '…' }` to `TenantScope.run`; limits are checked by database triggers (ADR-019). Platform routes use `PlatformScope.run` (ADR-020).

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

## Code conventions

- pnpm workspaces (hoisted), strict TypeScript, ESM with `.js` in relative imports for Node packages.
- NestJS modules match the module map in docs/architecture/overview.md §3. dependency-cruiser enforces boundaries; no circular dependencies.
- NestJS runs without decorator metadata: every constructor parameter needs an explicit `@Inject(Token)`.
- Shared Zod schemas in `packages/contracts`; validate every request (`new ZodPipe(schema)`) and every model output with them.
- Errors: throw `AppError(code)`. Codes live in `packages/contracts/src/errors.ts`, HTTP statuses in `apps/api/src/common/errors.ts`. Database guards raise SQLSTATE `AB000` with the code as the message.
- Tenant routes run through `TenantScope.run(req, permission, (tx, ctx) => …)`. Never query tenant tables outside it (or `withTenant` / `withUser` in packages).
- Every tenant write calls `appendAudit(tx, …)` in the same transaction; events others react to use `emitEvent(tx, …)` (typed in `packages/database/src/records.ts`).
- New permissions go in `PERMISSIONS` (and the system role templates) in `packages/contracts/src/permissions.ts`; `pnpm db:migrate` syncs them.
- Migrations: generated SQL plus custom SQL (`drizzle-kit generate --custom --name=…`) for RLS, grants, triggers and functions; statements separated by `--> statement-breakpoint`. Never edit an applied migration. Every new table with `tenant_id` enables RLS with policies, grants to `abos_app`, and a `(tenant_id, id)` key for composite foreign keys; `packages/database/test/rls.test.ts` fails otherwise.
- Every new route goes into `apps/api/src/openapi/document.ts`, then run `pnpm --filter @abos/api openapi`; tests fail otherwise.
- Web: colours and spacing come from the theme tokens in `apps/web-admin/src/app/globals.css`; shared pieces in `src/components/ui.tsx`. Unbuilt modules show a plain "not available yet" page, never sample data.
- Status columns are `text` with CHECK constraints. IDs are UUID v7 (`app_uuid_v7()`).

## Environment cautions

- API, worker and database tests need Postgres, Redis and Mailpit running (`pnpm db:up`). If Docker fails with a pipe error, Docker Desktop is not running.

- Windows reserves TCP 50000–50059 on this machine. Ports 3000, 3100, 3110, 4100, 5433, 55432, 56380, 56432, 56900, 51125 and 51126 belong to other projects. ABOS uses 57432 (Postgres), 57380 (Redis), 57900 (S3), 57125/57126 (Mailpit), 57883/57818 (EMQX MQTT and dashboard), 57710 (device gateway hooks), 4200 (API), 3210 (web-admin), 3220 (storefront), 57700 (hardware bridge).
- `python` is a Store stub on this machine; use `node -e` for scripts.
