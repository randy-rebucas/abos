# Milestone roadmap

The spec's seven phases (spec §18), split into milestones that each end in working, tested software. Each milestone ends with: the milestone report (what was built, files, tests run and results, known limits), an updated [../STATE.md](../STATE.md) and docs, and a commit.

| # | Milestone | Spec phase | Contents | Depends on |
|---|---|---|---|---|
| 0 | Architecture | — | Overview, domain model, AI and IoT design, ADRs, ER diagram, this roadmap | — |
| 1 | Platform foundation | 1 | Monorepo, local Docker stack, database with RLS harness, auth with MFA, tenants, branches, warehouses, memberships, roles and permissions, audit log, outbox, web-admin shell with tenant and branch switching | D-1, D-2 |
| 2 | Subscriptions and catalog | 1 | Plans, entitlements service, usage metering, control plane basics (tenants, plans, suspension, support access), product catalog with variants, barcodes and images | M1 |
| 3 | Inventory and procurement | 2 | Product ledger and balances, adjustments, transfers, reorder levels, expiry lots, suppliers, purchase orders, shipments, goods receipts, spreadsheet import | M2 |
| 4a | POS | 2 | Terminals, cash sessions, sales, recorded payments, voids, refunds, discounts and promotions, senior/PWD discount, BIR invoice numbers and X/Z readings, receipt printing (browser and ESC/POS over WebUSB) | M3, D-4 |
| 4b | POS offline and hardware | 2 | Offline sales with pre-allocated invoice blocks and a reconciliation queue, hardware bridge (label printer, scale, drawer without WebUSB), electronic journal export | M4a |
| 5a | Customers, loyalty and credit | 2 | Customers, loyalty points, customer accounts with credit limits and collections, wholesale price lists, customer import, customers on the POS | M4a |
| 5b | Finance: the books | 2 | Chart of accounts, automatic journal posting, manual journals and the month lock, expenses, supplier payments and payables aging, trial balance and account ledgers | M5a |
| 5c | Finance: reports | 2 | P&L, balance sheet, cash flow, branch profitability, sales and VAT summaries | M5b |
| 6a | Livestock core | 3 | Global species knowledge (structure and curation tools), species listings, tanks, livestock batches and ledger, quarantine, mortality with costing, individual animals | M5, D-5, D-8 |
| 6b | Livestock trade | 3 | Receiving livestock on POs with inspection and dead-on-arrival, livestock on the POS (online and offline), tank transfers, write-downs | M6a |
| 7a | Aquatic care | 3 | Water profiles and effective ranges, water tests, maintenance schedules, health observations, treatments with medication costing, mortality analysis, care overview | M6b |
| 7b | Breeding | 3 | Breeding pairs, events, eggs and fry stages, growth and feeding, transfers, release into stock with a cost pool | M7a |
| 8a | AI foundation | 4 | Model gateway (Claude, Voyage embeddings), AI credits and metering, AI request log and feedback, proposals, knowledge documents and retrieval, evaluation runner, rule-based compatibility engine | M7, D-7 |
| 8b | AI identification | 4 | Fish identification from photos, compatibility explanations worded by the model, their evaluation sets | M8a |
| 9a | AI assistants: care and health | 4 | Chat threads, care assistant and health assistant with cited answers, health observation proposals, their evaluation sets | M8 |
| 9b | AI assistants: consultant and business | 4 | Aquarium consultant over the catalog and the compatibility engine, business assistant over analytics read models | M9a |
| 10a | Customer ecosystem core | 5 | Customer accounts, owned aquariums, shop links and share grants, reminders, notifications and push, the Expo customer app | M9 |
| 10b | Customer AI and history | 5 | AI in the app through a linked shop, purchase history and loyalty, CRM link with consent, the shop's web view of shared aquariums | M10a |
| 11a | Aquarium services | 5 | Client aquariums, service requests, quotations, jobs and technicians, the staff app with offline work, service reports, contracts, bills charged at the till | M10b |
| 11b | Commerce | 5 | Storefront, cart and checkout, PayMongo on the shop’s own account, pickup and delivery zones, order handling and tracking, handover at the till | M11a, D-3 |
| 11c | Commerce: wholesale and app ordering | 5 | Wholesale ordering with price lists and credit, ordering from the customer app | M11b |
| 12a | IoT sensing | 6 | EMQX and the device gateway, device identity and credentials, MQTT and HTTP telemetry, calibration, rollups and retention, freshness, confirmed alerts, charts | M7, D-6 |
| 12b | IoT control | 6 | Commands with safety limits and acknowledgments, manual override reports, automation rules, remote configuration, firmware versions (done) | M12a |
| 13 | Production hardening | 7 | Load tests, security review, backups and restore drills, disaster recovery, billing validation, monitoring, docs, localization | all |

Order can change: IoT (12) depends only on tanks (7) and could move earlier if a hardware partner is ready.

## Milestone 1: platform foundation (done 2026-12-04)

### Scope

1. **Repository:** pnpm + Turborepo monorepo (ADR-014); `apps/api`, `apps/worker`, `apps/web-admin`; `packages/contracts`, `packages/database`, `packages/ui`, `packages/config`; strict TypeScript, ESLint with module-boundary rules, Prettier, Vitest.
2. **Local stack (Docker Compose):** PostgreSQL 17 with pgvector, Redis, S3-compatible storage, Mailpit. Ports in the 57xxx range (checked free on 2026-12-04): Postgres 57432, Redis 57380, S3 57900, Mailpit SMTP 57125 / UI 57126. API on 4200, web-admin on 3210.
3. **Database:** owner and application roles (application has no `BYPASSRLS`), migration runner, `withTenant` transaction helper that sets `app.*` settings, a test that fails if any `tenant_id` table lacks RLS, UUID v7 ids.
4. **Identity:** sign-up, email verification, sign-in, refresh, sign-out, password reset, TOTP MFA, sessions list and revoke (per D-1).
5. **Tenancy:** create a tenant (becomes owner), branches, warehouses, invitations, memberships with branch scope.
6. **Access:** permission registry in code, system roles seeded per tenant (owner, admin, branch manager, cashier, inventory manager, livestock specialist, technician, breeder, accountant), custom roles, guards that check permission strings.
7. **Audit and outbox:** `audit_logs` written in the same transaction as every change; `outbox_events` with a relay into BullMQ; the worker consumes a first event (invitation email).
8. **API:** `/api/v1`, OpenAPI document generated and checked by a test, error codes, idempotency-key middleware, rate limiting.
9. **Web-admin shell:** sign-in, MFA, tenant creation, tenant and branch switcher, members and roles screens, the navigation from spec §11 with empty placeholders hidden behind entitlements later.
10. **Tests:** unit, API integration against a real test database, cross-tenant access tests, permission escalation tests.

### What changed from this plan

- No Turborepo: `pnpm -r` is enough for now (ADR-014).
- Module boundaries are checked by dependency-cruiser (`pnpm depcheck`) instead of ESLint; ESLint itself is not set up yet.
- `packages/ui` and `packages/config` were not created: web-admin is the only UI so far, and configuration lives in `tsconfig.base.json`. They are added when a second app needs them. A `packages/security` package (token derivation, secret encryption, recovery codes) was added.
- Placeholder pages are not yet hidden by entitlements; entitlements arrive in Milestone 2.

## Milestone 2: subscriptions and catalog (done 2026-12-05)

### Scope

1. **Plans and entitlements:** plans, plan features and limits, add-ons, per-tenant overrides; an entitlements service the API checks on every feature route (alongside permissions); a trial on tenant creation.
2. **Usage metering:** counters for limited resources (branches, members, products, AI allocation later) checked inside the same transaction as the write.
3. **Control plane basics (ADR-006):** platform roles separate from tenant roles, MFA required; `/api/v1/platform/*` routes to list tenants, change plans, suspend and reactivate, and grant audited, time-limited support access.
4. **Catalog:** categories, brands, products with variants, SKUs and barcodes, units of measure, prices per branch, product images in S3 storage, tax class per product.
5. **Web-admin:** plan and usage page in settings, catalog screens, placeholder modules hidden when the plan lacks them, control plane route group.
6. **Tests:** entitlement denial, usage limits under concurrency, platform versus tenant permission separation, support access expiry and audit.

### What changed from this plan

- D-3 (billing part) and D-10 were confirmed with the recommended defaults: manual invoicing from the control plane, and the four plans from spec §14 stored as data, with no prices until the owner sets them.
- Metered limits are branches, warehouses and members (pending invitations count). Products and the periodic meters (AI, devices, storage) are not metered yet (ADR-019).
- Brand is a text field on the product, not a separate table. Add-ons are per-tenant overrides with an optional end date.

## Milestone 3: inventory and procurement (done 2026-12-05)

Scope confirmed with the owner on 2026-12-05: the core (stock ledger and balances, adjustments and opening stock, transfers, reorder levels, lots and expiry, suppliers, purchase orders, shipments, goods receipts, spreadsheet import) plus stock counts, purchase returns, landed costs and supplier invoices. Payables stay in Milestone 5.

1. **Ledger (ADR-021):** one database function writes every movement at weighted average cost, refuses negative stock and keeps balances and lot balances in the same transaction.
2. **Stock:** levels with low and out-of-stock filters, valuation by warehouse and category with stock in transit, the movement ledger, lots expiring soon, reorder levels with purchase suggestions.
3. **Documents:** adjustments (reasons with a direction; opening stock needs a cost), two-step transfers (dispatch, then receive with shortages), stock counts (full or partial, posted as differences).
4. **Procurement:** suppliers with prices and performance; purchase orders approved by a separate permission (`procurement.approve`); shipments with import documents in S3; goods receipts with inspection, rejected quantities, lots and landed costs; supplier invoices matched to receipts; returns to suppliers.
5. **Import:** products, opening stock, suppliers and supplier prices from CSV or XLSX; a preview checks every row and writes nothing; applying writes all rows or none.
6. **Tests:** balances equal movements, concurrent removals of the last unit, FEFO, rounding residue, landed cost sums, over-receipt and over-return, the ledger refusing direct writes, plan and permission denial.

### What changed from this plan

- Reorder levels live per variant and warehouse on the balance row, not on the variant.
- Purchase orders hold products only; livestock purchasing joins with the livestock module (Milestone 6).
- Lot and expiry are a `stock_lots` table rather than columns on each movement.

## Milestone 4a: POS (done 2026-12-05)

Decisions confirmed with the owner on 2026-12-05: payments are recorded, not taken through a gateway (D-3, sales part); each tenant registers its own terminals with BIR (D-4); Milestone 4 is split into 4a and 4b; receipts print through the browser by default and as ESC/POS over WebUSB when Chrome has a paired printer.

1. **Setup:** tax and receipt settings (registered name, TIN, VAT registration and rate, senior/PWD discount and rate, enabled payment methods, footer), terminals per branch selling from one of its warehouses, with BIR machine id, serial number and PTU.
2. **Selling (ADR-022):** item lookup by barcode, SKU or name; server-side pricing with branch prices, promotions (percent or amount, by scope, minimum quantity, dates, branch) or a permitted manual discount, senior citizen and PWD discount with VAT exemption, VAT breakdown; split payments with references and cash change; per-terminal invoice numbers that never reset; stock out through the ledger.
3. **After the sale:** receipts as data for printing; voids while the session is open; returns with their own numbers, proportional refunds and restocking at the original cost.
4. **Cash and readings:** cash sessions with float, pay-ins and pay-outs, and counted cash at close; X readings per session; Z readings per terminal with the accumulated grand total.
5. **Tests:** pricing and rounding, refunds that add up exactly, idempotent retries, numbers not consumed by failed sales, voids and returns restoring stock at cost, session and Z rules, insert-only records, branch visibility, the gateway stub.

### What changed from this plan

- Customer loyalty and customer accounts on sales wait for the CRM (Milestone 5); a sale stores the customer's name, TIN and address as text.
- Wholesale price lists wait for customer accounts (Milestone 5).
- Payment methods are a fixed list with per-tenant switches, not a table.
- Returns have no list of their own yet; X readings are computed, not stored.
- Spec §9 paths are used where the spec names them (`/sales`, `/sales/:id/refund`, `/cash-sessions`, `/cash-sessions/:id/close`); the rest sit under `/pos/`.

## Milestone 4b: POS offline and hardware (done 2026-12-05)

Decisions confirmed with the owner on 2026-12-05: offline sales are always accepted and settled through a reconciliation queue; tills hold blocks of 500 invoice numbers and stop selling after 72 hours offline; the hardware bridge is a Node service with a tray; the electronic journal is a text file per terminal and business date (as printed) plus a CSV, kept in file storage.

1. **Invoice blocks (ADR-023):** terminals marked "sells offline" number every sale from blocks issued by the database from the same counter as online numbers; unused numbers are cancelled explicitly (and automatically when offline selling is turned off).
2. **Offline till:** an offline pack (prices, promotions, blocks, the cashier's permissions) kept in the browser; sales queued in IndexedDB with the shared pricing code; sync in batches of up to 50, each sale recorded on its own (created, duplicate or rejected).
3. **Reconciliation queue:** stock shortfalls, late sales and price differences, settled from stock, as found stock, or acknowledged, by `pos.reconcile`.
4. **Z reading:** waits until every invoice number since the last Z is on a sale or cancelled (`sync_pending`).
5. **Electronic journal:** text as printed and CSV per terminal and business date; archived to file storage after each Z reading with a SHA-256.
6. **Hardware bridge:** `apps/hardware-bridge`, 127.0.0.1:57700, pairing code, signed print and drawer jobs to network printers, Windows shared printers or device paths; a Windows tray icon.
7. **Tests:** blocks and number rules, sync with shortfall, duplicates and refused sales, permissions of the cashier who sold offline, late sales, the Z gap check and cancellations, the journal and its archive, every resolution, turning offline off; the bridge's pairing, signatures, replay and a real TCP printer.

### What changed from this plan

- Scales stay on WebSerial in the browser; the bridge does printers and the drawer only.
- Label printers print through a Windows share in raw mode or a network port; there is no label designer yet.
- POS pricing moved to `packages/contracts` so the till and the API share it.

## Milestone 5a: customers, loyalty and credit (done 2026-12-05)

Decisions confirmed with the owner on 2026-12-05: Milestone 5 is split into 5a (customers) and 5b (finance); loyalty earns and redeems points with optional expiry; the POS sells on account to customers with a limit and terms, with collections and aging; finance (5b) is accrual with a Philippine SME chart of accounts.

1. **Customers (ADR-024):** records with addresses, classification, TIN, consent; search; archive guarded by balances; quick add and lookup at the till.
2. **Loyalty:** settings per tenant, earning on sales, points as a tender, manual adjustments, FIFO expiry, reversal on voids and returns.
3. **Customer accounts:** credit limit, terms and hold; the `account` tender; collections allocated to open items; payment voids; opening balances and write-offs; statements and aging.
4. **Price lists:** per-variant prices with volume tiers for wholesale customers, used by the POS instead of branch prices and promotions.
5. **Import:** the customers kind with opening points, credit limit and opening balance.
6. **Web-admin:** Customers module (list, detail with loyalty, account, payments and purchases), price lists, receivables, Settings › Loyalty, the customer on the till and receipts.

### What changed from this plan

- The roadmap's single Milestone 5 became 5a and 5b.
- Aquarium profiles, service history and recommendations on the customer record wait for their milestones (7, 10 and 11).
- Offline tills sell without customers.

## Milestone 5b: finance, the books (done 2026-12-05)

Decisions confirmed with the owner on 2026-12-05: Milestone 5b is the books and 5c the reports; expenses are simple (category, branch, amount with VAT, paid now or a bill, optional receipt photo, no approval); payables are supplier payments against open invoices, oldest first or chosen, with aging and supplier credits from purchase returns; EWT is a manual journal; automatic entries for a locked month go to the first open day and keep their date.

1. **Chart of accounts (ADR-025):** a Philippine SME chart seeded per tenant, editable; balances and account ledgers.
2. **Automatic journals:** sales, voids, returns, cash session close, offline shortfalls, collections, account entries, loyalty, stock adjustments, counts, transfers, goods receipts, purchase returns and supplier invoices, each in its document's transaction.
3. **Manual journals and the month lock:** balanced entries in open months, reversal once; lock through a past month end, reopen with a reason.
4. **Expenses:** categories mapped to accounts, paid or billed, pay later, void, receipt photo.
5. **Payables:** supplier payments with credits, voids, open items per supplier, aging for suppliers and bills.
6. **Trial balance** for a period and branch.
7. **Web-admin:** a Finance module (accounts, journals, trial balance, expenses, payables, the lock) and Settings › Finance.

### What changed from this plan

- The roadmap's Milestone 5b was split into 5b (the books) and 5c (the reports).
- Journals are posted in the document's transaction, not from outbox events as ADR-024 expected.
- Documents from before 5b get no entries; opening balances are a manual journal.

## Milestone 5c: finance reports (done 2026-12-05)

Decisions confirmed with the owner on 2026-12-05: basic reports on every plan (P&L, balance sheet, sales and VAT summaries), advanced reports from Professional (cash flow, branch profitability, comparisons); cash flow by the direct method; branch profitability with an Unassigned column and an optional spread by revenue; comparisons with the previous period and last year, CSV and print.

1. **Statements (ADR-026):** profit and loss, balance sheet, cash flow, branch profitability, from the journal.
2. **Summaries:** sales by day, month, branch, category or product with tenders and voids; VAT per month with the ledger beside it.
3. **Web-admin:** a Reports area in Finance with filters, presets, comparisons, CSV downloads and a print layout.

### What changed from this plan

- Livestock profitability (spec §3.11) waits for livestock costing in Milestone 6.
- BIR VAT and withholding forms are not produced; the VAT summary is their working paper.

## Milestone 6a: livestock core (done 2026-12-05)

Decisions confirmed with the owner on 2026-12-05: both mortality policies, per tenant, default "expense" (D-5); curation tools with no seeded species (D-8); quarantine required by default (14 days), per species group, waivable; early release needs a permission and a reason; Milestone 6 split into 6a and 6b.

1. **Species knowledge (ADR-028):** platform curation of species with per-fact citations, sources, publishing and versions; tenants read published species.
2. **Livestock ledger (ADR-027):** tanks, species listings, batches with opening stock, positions, statuses and quarantine, mortality with costing and journals, voids, individual animals.
3. **Web-admin:** livestock, tanks and species screens; platform species and sources screens.

### What changed from this plan

- Receiving with inspection and livestock on the POS moved to Milestone 6b, with tank transfers and write-downs.
- Batches start as opening stock only until 6b; there is no 'received' status: new stock starts in quarantine (or saleable when the group is waived). A 'sick' status was added.

## Milestone 6b: livestock trade (done 2026-12-05)

Decisions confirmed with the owner on 2026-12-05: dead-on-arrival heads are a supplier claim and never enter stock; the POS takes the oldest saleable batch (FIFO) and the cashier may choose another batch or tank; offline tills sell from their last-synced saleable batches and shortfalls go to reconciliation; livestock returns are refunded, never restocked as saleable, with an optional new quarantine batch.

1. **Receiving (ADR-029):** livestock lines on purchase orders and goods receipts, with dead-on-arrival, rejected heads and a tank; posting creates batches valued with landed cost; DOA on supplier performance.
2. **POS:** livestock on the till (online and offline) with FIFO batch picking, batch, tank and animal override, voids, returns with optional requarantine, and livestock shortfall reconciliation.
3. **Moves and value:** tank transfers and write-downs with journals.
4. **Web-admin:** livestock lines on POs, receipts and the till; transfer and write-down screens; exception, return and supplier screens updated.

### What changed from this plan

- Livestock cannot be returned to suppliers yet; DOA claims are recorded but do not produce debit notes.
- Shipments and acclimation times on the receipt line were not added; inspection notes and condition cover them for now.

## Milestone 7a: aquatic care (done 2026-12-05)

Decisions confirmed with the owner on 2026-12-05: Milestone 7 is split into 7a (care) and 7b (breeding); safe ranges come from published species and aquarium-type profiles (platform knowledge, a source per range), overridable per tank, and nothing is seeded; a treatment dose from stock adds its cost to the treated batches; bred offspring will be released saleable by default (7b).

1. **Water (ADR-030):** water profiles curated in the control plane; a tank's effective ranges with their sources and conflicts; per-tank overrides; water tests (one tank or its whole system group) judged and stored with their ranges; out-of-range events.
2. **Maintenance:** recurring schedules, work records that move them, voids that move them back, due and overdue lists.
3. **Health:** observations; treatments of batches or a tank (sick while treated, back to their previous status when closed); doses from stock into the batch cost pool with a journal; mortality analysis; the care overview.
4. **Web-admin:** tank detail with water and maintenance, the care area, treatments and doses, mortality analysis, water profiles in the control plane.

### What changed from this plan

- Breeding moved to Milestone 7b.
- "Tank systems" stay the tank's system group name; a water test can cover the whole group.
- Doses cannot be voided; observations have no photos (AI photo analysis comes in Milestone 8).

## Milestone 7b: breeding (done 2026-12-05)

Decisions confirmed with the owner on 2026-12-05: broodstock is a batch status (never sold); eggs and fry are work in progress until released; the pool takes feed and supplies from stock, direct costs and treatment doses; releases may be partial, with losses absorbed by the pool.

1. **Broodstock and pairs (ADR-031):** the `broodstock` batch status; setting part of a batch aside (heads or tagged animals) with its share of value; pairs of a tagged sire and dam, or spawning groups of broodstock batches; retiring pairs.
2. **Nursery:** spawns that start fry batches; hatching, stages, losses, recounts, tank moves and growth records, all through the fry batch ledger.
3. **Cost pool:** feed from stock, direct costs paid or allocated from a booked expense (voidable once), the fry share of treatment doses; the 1230 Livestock in breeding account; partial releases into bred livestock batches (saleable, or quarantined by a tenant setting) with their share of the pool; closing with a breeding loss (5050).
4. **Insights:** hatch and survival rates, cost per released head and offspring sales against cost, per pair, per fry batch and in the breeding report.
5. **Web-admin:** fry batches with every action, pairs, broodstock set-aside, spawn form, the report; broodstock in the batch status actions; fry batches in treatments; the bred quarantine setting.

### What changed from this plan

- "Transfers" are moves of a fry batch between tanks; a fry batch is in one tank at a time.
- Spawns cannot be voided; a mistaken one is closed with a reason.
- Feedings are recorded on the fry batch, not linked to tank feeding schedules.

## Milestone 8a: AI foundation (done 2026-12-05)

Built as planned; see ADR-032 and the Milestone 8a section of [../STATE.md](../STATE.md).

Decisions confirmed with the owner on 2026-12-05 (D-7): Claude through the official Anthropic SDK for language and vision (default model `claude-opus-5-5`, set per feature in the control plane); Voyage AI for embeddings; each plan gets monthly AI credits, and add-on credits are a control-plane override; Milestone 8 is split into 8a (foundation) and 8b (identification).

1. **Model gateway (`packages/ai-sdk`):** provider adapters (Anthropic messages with structured output validated by Zod; Voyage embeddings), timeouts and retries, a price table, cost in micro-US dollars and credits. No key: `provider_not_configured`.
2. **Metering:** the `ai_credits` monthly allowance per plan (1 credit = US$0.01 of provider cost), checked before each request; an insert-only AI request log with tokens, images, cost, latency and outcome; feedback on a request; a tenant switch to turn AI off; platform switches and a model per feature.
3. **Proposals (ADR-010):** a proposal table, list, confirm through the owning module's service with that module's permission, reject; the first kind is a purchase order draft.
4. **Knowledge and retrieval:** tenant documents (care sheets, policies) and global documents built from published species knowledge; chunks with full-text search and Voyage embeddings (pgvector), embedded by the worker; hybrid search over global documents plus the caller's tenant.
5. **Evaluation:** an `evals/` dataset format and a runner that records runs; the compatibility suite runs in `pnpm test`.
6. **Compatibility engine:** deterministic, from published species facts: water type and ranges, temperament, size and predation, reef safety, plants, group size, tank volume and the tank's current livestock; verdicts `compatible`, `conditionally_compatible`, `not_recommended`, `insufficient_information`, each with reasons and citations.
7. **Web-admin:** AI settings and usage, request log with feedback, proposals inbox, knowledge documents and search, compatibility checker; control plane AI page (switches, models, usage, evaluation runs, knowledge reindex).

## Milestone 8b: AI identification (done 2026-12-05)

Built as planned with the changes below; see ADR-033 and the Milestone 8b section of [../STATE.md](../STATE.md).

Decisions confirmed with the owner on 2026-12-05: up to four photos, no video; photos kept 90 days and copied into a batch's photo history only on request; species the model names but nobody has published are shown, marked as having no published knowledge; evaluation in two tiers (recorded answers in `pnpm test`, licensed photos against the real model with `pnpm ai:evaluate --live`).

1. **Photos:** upload one at a time, re-encoded without metadata; 24-hour expiry if unused, 90 days once used; the worker deletes expired photos.
2. **Identification:** `POST /species/identify` with one to four photos and optional origin, tank or water type, and notes; ranked candidates with look-alikes, published knowledge and limitations, decided by shared rules; history and detail; feedback through the request log.
3. **Batch photo history:** upload, copy from an identification, list, delete.
4. **Compatibility explanations:** the rules' result worded by a language model, refused unless it keeps the verdict, cites real checks, covers conflicts and missing knowledge, and avoids health and medication.
5. **Evaluation:** recorded suites for identification and explanations; the live identification suite and its photo folder (empty until licensed photos are added).
6. **Web-admin:** identify page, identification history and result, batch photos, "explain in plain words" on the compatibility checker.

### What changed from this plan

- Identification, explanations and batch photos live in the livestock module (they need species knowledge, tanks and batches); `livestock` may use only the AI runner.
- The spec's alias route `POST /ai/fish-identification` is not built.
- The live suite has no photos yet, so model accuracy is not measured.

## Milestone 9a: AI care and health assistants (done 2026-12-05)

Built as planned with the changes below; see ADR-034 and the Milestone 9a section of [../STATE.md](../STATE.md).

Decisions confirmed with the owner on 2026-12-05: Milestone 9 split into 9a (care and health) and 9b (aquarium consultant and business assistant); shop staff only, in web-admin (customers in Milestone 10); threads deleted 180 days after their last message, the request log keeping cost and tokens only; the health assistant may propose a health observation, never a treatment.

1. **Threads:** private to their author, at most 40 messages, append-only messages, deletion and a purge in the worker that also expire the photos.
2. **Care assistant:** questions with an optional tank, batch and species; answers made of statements that each cite published knowledge, the business's documents or its records; missing knowledge listed, not invented.
3. **Health assistant:** symptoms, up to four photos, tank and batch; visible signs, water and environment, possibilities (never a diagnosis), next observations, what would help to know, and an escalation level that records can raise but the model cannot lower.
4. **Proposals:** a health observation for the batch, confirmed (with corrections) by a person with `health.record`.
5. **Evaluation:** recorded suites for both assistants.
6. **Web-admin:** AI assistant page (new question and thread list), thread view with sources, proposal link, feedback and follow-ups; "Ask the health assistant" on the batch page.

### What changed from this plan

- The assistants are their own module (`assistants`), not part of `ai`; `ai` may import the observations service only to confirm observation proposals.
- The spec route `POST /ai/fish-health-assessment` is not built; the health assistant is a thread under `/assistant/conversations`.
- Health possibilities use the model's general knowledge and must cite the evidence they rest on; no treatment information is shown at all.

## Milestone 9b: AI aquarium consultant and business assistant (done 2026-12-06)

Built as planned with the changes below; see ADR-035 and the Milestone 9b section of [../STATE.md](../STATE.md).

Decisions confirmed with the owner on 2026-12-06: the shopping list prints, downloads as CSV and loads into a POS cart that the cashier reviews; only species the business lists, out-of-stock ones marked; both assistants under the `ai.assistants` plan feature, each business tool also needing its report's permission and plan feature; "money after operating expenses" shows operating profit and the cash position side by side.

1. **Aquarium consultant:** a thread with an optional branch; plans from the business's catalog products and species listings, with prices, totals, stock status and budget worked out in code, and the compatibility rules run on the planned livestock and tank.
2. **Shopping list:** print, CSV and "Load into POS" (a draft cart the till prices again; nothing is written by the AI).
3. **Business assistant:** six fixed read-only tools chosen by a planner call, filtered by permission and plan feature, run under RLS; answers whose figures must appear in the results they cite, shown with the result tables and report links.
4. **Evaluation:** recorded suites for both.
5. **Web-admin:** the assistant page offers all four assistants; plan and result views; print page for plans; draft loading in the till.

### What changed from this plan

- The spec's tool names are grouped into six tools (`species_profitability`, `batch_mortality`, `restock_candidates`, `supplier_prices`, `receivables_aging`, `cash_after_expenses`); they query the ledgers directly, as the reports do, rather than separate read models.
- The consultant uses the shared compatibility check (`livestock/compatibility.ts`), which now accepts a planned tank in place of a real one.

## Milestone 10a: customer ecosystem core (done 2026-12-06)

Built as planned with the changes below; see ADR-036 and the Milestone 10a section of [../STATE.md](../STATE.md).

Decisions confirmed with the owner on 2026-12-06: Milestone 10 split into 10a (core) and 10b (AI in the app, purchase history and loyalty, the shop's web view); customers in the same `users` table; a shop code or QR to link, chosen aquariums shared read-only and revocably with every shop read logged for the customer; customer AI only through a linked shop with the feature, on its credits with a per-customer cap.

1. **Customer-owned data:** aquariums with equipment, livestock and plants (published species optional), water tests with ranges from published species facts, maintenance logs; owner-only RLS, no tenant.
2. **Linking and sharing:** shop link codes and QR, customer links (either side can end them), read-only share grants, the shop's read API with an access log the customer sees.
3. **Reminders and notifications:** schedules in the device's time zone, fired by the worker into the in-app inbox and, when configured, Expo push.
4. **Customer app:** `apps/mobile-customer` (Expo SDK 58, expo-router).
5. **Web-admin:** Settings → Customer app (code, QR, linked customers, end a link).

### What changed from this plan

- The shop's read API for a shared aquarium is built in 10a; its web-admin page moves to 10b with the CRM link.
- Platform support access to a tenant leaves out customer aquariums (customers shared with the shop, not with ABOS).
- The app has no offline capture yet; the spec's offline capture is for staff mobile.


## Milestone 10b: customer AI and history (done 2026-12-06)

Built as planned with the changes below; see ADR-037 and the Milestone 10b section of [../STATE.md](../STATE.md).

Decisions confirmed with the owner on 2026-12-06: the shop proposes the CRM link and the customer approves it in the app; once linked, the app shows every past sale of that record; loyalty is balance, history and a member QR for the till; customer AI is off until the shop turns it on with a per-customer monthly cap (suggested 50 credits), and the customer picks the shop per question.

1. **CRM link with consent:** proposals from the shop, decisions in the app, either side can end it.
2. **History and loyalty:** purchases, receipts and points through definer functions; a member code and QR the till finds.
3. **Customer AI:** identification, the care assistant and worded compatibility on a linked shop's credits with a per-customer cap; the compatibility rules for a home aquarium are free.
4. **Web-admin:** customer AI settings, CRM link actions and the shared aquarium view.
5. **Customer app:** shop pages with history, loyalty and member card, AI screens with the shop picker.

### What changed from this plan

- Customers get identification, the care assistant and compatibility; the health assistant stays shop-only.
- The customer care assistant searches published knowledge by words only, without the shop's documents.

## Milestone 11a: aquarium services (done 2026-12-06)

Built as planned with the changes below; see ADR-038 and the Milestone 11a section of [../STATE.md](../STATE.md).

Decisions confirmed with the owner on 2026-12-06: Milestone 11 split into 11a (services) and 11b (commerce, with D-3 decided at its start); services are the `services` plan feature in Professional and up; technicians use a new Expo staff app that works offline and syncs, with conflicts flagged; a finished job or a contract period is billed through the till.

1. **Client aquariums and requests:** shop records of a customer's aquarium (address, optional published water profile, optional link to an aquarium the customer shares); requests from staff or from the customer app.
2. **Quotations:** catalog lines at the branch price, sent to the customer, approved or declined in the app or recorded by staff, expired after their date.
3. **Jobs and work:** scheduling with technicians, the staff app's offline pack, work records synced by client UUID, readings judged against the profile, photos, materials out of stock (shortfalls to the office), the service report.
4. **Billing:** a bill per finished job or contract month, charged whole at the till; a void reopens it.
5. **Contracts:** visits created 14 days ahead and monthly fee bills by the worker.
6. **Apps:** web-admin pages and the till's bill loading; `apps/mobile-staff`; service screens in the customer app.

### What changed from this plan

- The spec's `service_catalog` is the product catalog (service items); `service_appointments` and `technician_assignments` are `service_jobs` and `service_job_technicians`; `service_invoices` are `service_bills`, charged by the POS, which issues the invoice.
- Commerce (storefront, orders, delivery, online payments) moves to 11b.

## Milestone 11b: commerce (done 2026-12-06)

Built as planned with the changes below; see ADR-039 and the Milestone 11b section of [../STATE.md](../STATE.md).

Decisions confirmed with the owner on 2026-12-06: D-3 is PayMongo (hosted Checkout and webhooks) behind the gateway interface; each shop connects its own PayMongo account; live animals online for pickup or the shop’s own delivery zones only, never by courier; commerce split into 11b (storefront and orders) and 11c (wholesale and app ordering).

1. **Storefront settings:** the slug, published products and listings, online branches, delivery zones with fees, livestock rules and blocked listings, and the PayMongo account.
2. **Public storefront:** `apps/web-storefront` with the catalog, item pages, a browser cart priced by the API, checkout through PayMongo, and the buyer’s orders and tracking.
3. **Orders:** stock held by open orders, verified webhooks confirmed by reading the checkout again, expiry and late payments, cancel and full refunds, staff moves and tracking notes, buyer emails.
4. **Till:** open orders loaded into the cart and handed over in one sale, with the `online` tender for what was paid online.

### What changed from this plan

- The spec’s `storefronts` and `storefront_products` are `storefront_settings`, `storefront_branches` and `storefront_items`; `shipping_rules` are `delivery_zones` (postal codes, fee, livestock allowed, blocked listings); `online_payments` are `order_payments`; `shipments` and `delivery_tracking` are order statuses and `order_events`. There is no `shopping_carts` table: the cart lives in the browser.
- Orders are invoiced at the till, not by the storefront.
- Listings sold one named animal at a time are not sold online.
- Wholesale ordering and ordering from the customer app move to 11c.


## Milestone 11c: wholesale and app ordering (done 2026-12-06)

Built as planned; see ADR-040 and the Milestone 11c section of [../STATE.md](../STATE.md).

Decisions confirmed with the owner on 2026-12-06: buyers are invited by email from a wholesale customer's record (several per business); wholesale orders wait for the shop to confirm, which may lower quantities; buyers with credit may order on account (checked at confirmation, charged at the till), others pay online or at pickup; native shop screens in the customer app with PayMongo in the in-app browser and a deep link back.

1. **Buyers:** invitations by email, accepting on the storefront with the invited email, removal by staff.
2. **Wholesale prices and orders:** price-list prices and tiers for buyers, orders that wait for the shop, confirmation with lower quantities, orders on account within the credit left, handover with the account tender.
3. **Customer app:** linked shops' stores, catalog, item, cart and checkout, PayMongo and the return link, orders and tracking, push for order notifications.

### What changed from this plan

- Push now covers every in-app notification, not only reminders.
- Store slugs that the storefront uses for its own pages are reserved.

## Milestone 12a: IoT sensing (done 2026-12-06)

Built as planned; see ADR-041 and the Milestone 12a section of [../STATE.md](../STATE.md).

Decisions confirmed with the owner on 2026-12-06: D-6 EMQX, with logins and topics checked by the ABOS device gateway; usernames and secrets now, client certificates later; Milestone 12 split into 12a sensing and 12b control; devices are the shop's, on its tanks, under a new `iot` plan feature in Business and Enterprise with a device limit.

1. **Devices:** registration, placement on tanks with history, credentials issued once and revocable, status, retirement.
2. **Telemetry:** EMQX and the device gateway, HTTP ingest, shared validation and unit conversion, calibration offsets, partitions, hourly and daily rollups, retention.
3. **Alerts:** confirmation by consecutive readings, a second sensor or a water test; equipment limits; freshness; emails; acknowledge and resolve.
4. **Screens:** devices, device page with chart, alerts, settings, the tank's sensors card; a development simulator.

### What changed from this plan

- An alert clears itself when readings return in range or data resumes, but a person still resolves it with a note.
- Water level, flow and pump power are judged against per-tank equipment limits, because species knowledge has no range for them.

## Milestone 12b: IoT control (done 2026-12-06)

Built as planned; see ADR-042 and the Milestone 12b section of [../STATE.md](../STATE.md).

Decisions confirmed with the owner on 2026-12-06 (D-12): lights, feeders and pumps first, heaters monitored only; the one automatic action is a confirmed leak switching the tank's pumps off; schedules run on the device as versioned configuration; firmware versions tracked against an approved version, without over-the-air updates.

1. **Outputs and limits:** outputs per device with safety limits inside hard limits, checked in the database.
2. **Commands:** permission, idempotency key, manual override, supersede, delivery over MQTT and HTTP, acknowledgment, failure and expiry.
3. **Schedules:** versioned configuration delivered as a command; the version the device runs.
4. **Leak rule:** per tank, off by default; pumps off on a confirmed leak; email when it fails.
5. **Firmware:** reported history and approved versions.
6. **Screens:** equipment controls, schedule editor, command log, approved firmware, the leak rule switch; the simulator answers commands.

### What changed from this plan

- Per-type limits became per-output limits inside hard limits, since two lights on one tank can need different maximums.
- Pump interval limits apply to people only; an automatic switch-off is never held back.
