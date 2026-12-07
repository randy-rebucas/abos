# Project state

Where the build stands, so work can resume in any session. Update this file at the end of every session that changes anything.

- **Spec:** [spec/abos-spec.md](spec/abos-spec.md) (verbatim from the owner). Interpretations and gaps: [spec/spec-notes.md](spec/spec-notes.md).
- **Plan:** [architecture/roadmap.md](architecture/roadmap.md), milestone by milestone.
- **Last updated:** 2026-12-06, web apps audited and gaps fixed (see "Web apps audit"); web-admin moved to shadcn/ui (see "Web admin on shadcn/ui"); Milestone 12b (IoT control) done; next is Milestone 13 (see the roadmap; D-9 is needed by then).

## Milestone status

| # | Milestone | Status |
|---|---|---|
| 0 | Architecture | Done (2026-12-04) |
| 1 | Platform foundation | Done (2026-12-04) |
| 2 | Subscriptions and catalog | Done (2026-12-05) |
| 3 | Inventory and procurement | Done (2026-12-05) |
| 4a | POS: sales, payments, BIR readings | Done (2026-12-05) |
| 4b | POS offline and hardware | Done (2026-12-05) |
| 5a | Customers, loyalty and credit | Done (2026-12-05) |
| 5b | Finance: the books | Done (2026-12-05) |
| 5c | Finance: reports | Done (2026-12-05) |
| 6a | Livestock core and species knowledge | Done (2026-12-05) |
| 6b | Livestock trade | Done (2026-12-05) |
| 7a | Aquatic care: water, maintenance, health | Done (2026-12-05) |
| 7b | Breeding: broodstock, pairs, fry batches, cost pool, releases | Done (2026-12-05) |
| 8a | AI foundation: gateway, credits, proposals, retrieval, evaluation, compatibility engine | Done (2026-12-05) |
| 8b | AI identification: photos, identification, batch photo history, worded compatibility explanations, recorded and live evaluation | Done (2026-12-05) |
| 9a | AI assistants: care and health (chat threads, cited answers, health observation proposals) | Done (2026-12-05) |
| 9b | AI assistants: aquarium consultant and business assistant | Done (2026-12-06) |
| 10a | Customer ecosystem core: customer accounts, owned aquariums, share grants, reminders, notifications, Expo customer app | Done (2026-12-06) |
| 10b | Customer ecosystem: AI in the customer app, purchase history and loyalty, shop view of shared aquariums | Done (2026-12-06) |
| 11a | Aquarium services: requests, quotations, technicians, appointments, service reports, contracts, staff app for technicians, billing through the till | Done (2026-12-06) |
| 11b | Commerce: public storefront, cart, checkout, PayMongo payments, pickup and delivery zones, order handling and tracking | Done (2026-12-06) |
| 11c | Commerce: wholesale ordering with price lists, ordering from the customer app | Done (2026-12-06) |
| 12a | IoT sensing: devices and credentials, EMQX and the device gateway, telemetry, calibration, rollups, freshness, confirmed alerts, charts | Done (2026-12-06) |
| 12b | IoT control: commands with safety limits and acknowledgments, manual overrides, automation rules, remote configuration, firmware versions | Done (2026-12-06) |
| 13 | See roadmap | Not started |

## Decisions confirmed

| Date | Decision |
|---|---|
| 2026-12-04 | ABOS is a new, fully separate repository. No code is taken from AI FishCare (ADR-001). |
| 2026-12-04 | Start with architecture documents before any code. |
| 2026-12-04 | Stack from the spec: Next.js, Expo, NestJS, PostgreSQL + pgvector, Redis/BullMQ, MQTT, S3-compatible storage (spec §5, final decision). |
| 2026-12-04 | D-1: authentication is built into the API (Argon2id passwords, short JWT access tokens, rotating refresh tokens, TOTP MFA with recovery codes). OIDC social sign-in comes later. |
| 2026-12-04 | D-2: Drizzle ORM with SQL migrations (ADR-013 accepted). |
| 2026-12-05 | D-3 (billing part): ABOS bills its subscribers by manual invoicing; staff record payments in the control plane (status active, paid-through date, note). Online payment stays open for M4. |
| 2026-12-05 | D-10: the four launch plans from spec §14 (Starter, Professional, Business, Enterprise) are seeded as data with limits below; the 14-day trial uses Business. **Prices are not set**: the owner sets them in the control plane (Plans). |
| 2026-12-05 | M3 scope: core (ledger, balances, adjustments, transfers, reorder levels, expiry lots, suppliers, POs, shipments, goods receipts, import) plus stock counts, purchase returns, landed costs and supplier invoices (payables stay in M5). Transfers are two-step (dispatch, then receive with shortages). Purchase orders need approval by a separate permission. Import accepts CSV and XLSX. |
| 2026-12-05 | D-3 (sales part): the POS records payments only: cash with change, card on the shop's own terminal, GCash, Maya, QR Ph and bank transfer with a reference number. A gateway interface exists and answers `provider_not_configured` until a gateway is chosen. |
| 2026-12-05 | D-4: each tenant registers its own terminals with BIR (PTU per machine). ABOS provides the features: per-terminal invoice numbers that never reset, VAT breakdown, senior citizen and PWD discounts, X and Z readings, accumulated grand total. Tax settings are data. **The owner confirms the details with a tax adviser before the first live tenant.** |
| 2026-12-05 | Milestone 4 is split: 4a terminals, cash sessions, sales, payments, voids, refunds, discounts and promotions, BIR invoices and X/Z readings, receipt printing; 4b offline sales with pre-allocated invoice blocks and the hardware bridge. Receipts print both ways: browser print by default, and ESC/POS over WebUSB (with the cash-drawer kick) when Chrome has a paired printer. |
| 2026-12-05 | M4b: offline sales are always accepted; stock a till could not cover becomes a shortfall in a reconciliation queue for the branch manager (the ledger stays non-negative). A till holds a block of 500 pre-issued invoice numbers and stops selling after 72 hours offline. The hardware bridge is a Node service on 127.0.0.1 with a tray. The electronic journal is a text file per terminal and business date (as printed) plus a CSV, downloadable and kept in S3. |
| 2026-12-05 | Milestone 5 is split: 5a customers, loyalty, customer accounts with credit, wholesale price lists, customer import and customers on the POS; 5b chart of accounts, automatic journal posting, expenses, AR/AP, cash flow, P&L, branch profitability, sales and VAT reports. Loyalty earns and redeems: the shop sets points per amount spent and a value per point, points pay at the POS, optional expiry after N months, returns take points back. The POS sells on credit (an "account" payment) to customers with an approved limit and terms; collections are recorded against open charges with aging. Accounting is accrual with a Philippine SME chart of accounts seeded per tenant (editable), automatic posting, manual journals and a monthly period lock; tax reports are VAT and sales summaries, BIR forms wait for the tax adviser. |
| 2026-12-05 | Milestone 5b is split: 5b the books (chart of accounts, automatic and manual journals, monthly lock, expenses, supplier payments, trial balance); 5c the reports (P&L, balance sheet, cash flow, branch profitability, sales and VAT summaries). Expenses are simple: category mapped to an account, branch, amount with input VAT, paid now (cash drawer, bank, e-wallet) or left as a bill, optional receipt photo, no approval; voids reverse. Payables: supplier payments (full or partial, cash or bank) against open supplier invoices, oldest first or chosen, payables aging, purchase returns become supplier credits; withholding tax (EWT) is a manual journal for now. An automatic journal for a locked month is dated the first day of the first open month, keeping the original date as a reference. |
| 2026-12-05 | Milestone 5c reports: basic reports (every plan, `reports.basic`) are P&L, balance sheet, sales summary and VAT summary; advanced reports (Professional and up, `reports.advanced`) are cash flow, branch profitability and period comparisons. Cash flow uses the direct method (money in and out of cash, bank and e-wallet accounts grouped by cause). Branch profitability shows overheads without a branch in an "Unassigned" column, with an optional spread over branches by share of sales. Statements can compare with the previous period and the same period last year; every report downloads as CSV and has a print layout (browser Save as PDF). |
| 2026-12-05 | D-5: both mortality policies, chosen per tenant; new tenants default to **expense as loss** (the owner confirms with an accountant). D-8: Milestone 6 builds the species knowledge structure and control-plane curation tools with a source on every fact; **nothing is seeded**, and shops can list species before they are curated. Milestone 6 is split: 6a species (global and tenant listings), tanks, batches and the livestock ledger, quarantine and status, mortality with costing and journals, individual animals; 6b receiving livestock on POs and goods receipts, livestock on the POS (online and offline), tank transfers and write-downs. Quarantine is required by default (14 days, per tenant and species group), waivable per species group; early release needs a permission and a reason. |
| 2026-12-05 | Milestone 6b: dead-on-arrival heads never enter stock; they are recorded on the receipt line as a supplier claim (shown on supplier performance) and only live heads are valued. The POS takes the oldest saleable batch at the branch (FIFO) and the cashier may choose another batch or tank; quarantined, on-hold and sick batches are never offered. Offline tills sell livestock from their last-synced saleable batches; on sync, lines whose batch is no longer saleable or lacks heads go to the reconciliation queue. Livestock returns refund the customer but never restock saleable stock: the cost is booked as a loss, and a returned live animal may optionally go into a new quarantine batch. |
| 2026-12-05 | Milestone 7 is split: 7a aquatic care (tank systems, water readings with effective safe ranges, maintenance schedules and logs, health records and treatments); 7b breeding (pairs, events, eggs and fry stages, growth and feeding, release into stock with a cost pool). Safe ranges: the intersection of curated species ranges, narrowed by aquarium-type profiles that platform knowledge staff publish with a citation per range, overridable per tank; nothing is seeded, and without data a reading shows "no reference range". A treatment may consume a stocked product (an inventory movement) whose cost goes into the batch cost pool; starting a treatment puts the batch in `sick`; ABOS gives no dosing advice. Bred offspring are released as saleable by default (a tenant setting can require quarantine); broodstock is never offered at the POS. |
| 2026-12-05 | Milestone 7b breeding: parents are held as livestock with a new `broodstock` batch status (never offered at the POS, still counted and valued); a pair names tagged individuals (sire, dam) or whole broodstock batches (group spawners), and part of a batch can be set aside as a new broodstock batch. Eggs and fry are work in progress outside the livestock ledger: a fry batch has its own insert-only ledger of counts and cost, and its value sits in a "Livestock in breeding" asset account. Its cost pool takes feed and supplies from stock, manual direct costs (paid from cash or bank, or allocated from an expense already booked) and treatment doses given to its tank. Releases are partial (lots, for example graded sizes), each taking cost by head count; fry losses lower the count and stay in the pool; whatever is left when a fry batch closes is booked as a breeding loss. |
| 2026-12-05 | D-7: Claude (Anthropic SDK) for language and vision, default model `claude-opus-5-5`, chosen per feature in the control plane; Voyage AI for embeddings (pgvector). AI usage is capped by monthly AI credits per plan (1 credit = US$0.01 of provider cost); add-on credits are a control-plane override. Milestone 8 is split: 8a foundation (gateway, credits, request log, proposals, knowledge retrieval, evaluation runner, rule-based compatibility engine); 8b fish identification and compatibility explanations worded by the model. |
| 2026-12-05 | Milestone 8b: identification takes up to four photos and no video; photos are kept 90 days (24 hours if unused) and copied into a batch's photo history only on request; species the model names but nobody has published are shown, marked "no published knowledge"; evaluation in two tiers, recorded answers in `pnpm test` and licensed photos against the real model on request (ADR-033). |
| 2026-12-05 | Milestone 9 is split: 9a chat threads, the care assistant and the health assistant (answers only from published knowledge and the business's documents, with citations); 9b the aquarium consultant (the business's catalog and prices) and the business assistant (read-only report tools). Assistants are for shop staff in web-admin only; customers get them with the mobile app in Milestone 10. Chat threads are deleted 180 days after their last message (the request log keeps cost and tokens, not the text). The health assistant may propose a health observation that a person with `health.record` confirms; it never proposes a treatment, medication or dose. |
| 2026-12-06 | Milestone 9b: the aquarium consultant suggests only species the business lists (out-of-stock ones marked, not hidden), prices everything from the catalog in code, and checks the stocking with the compatibility rules; its shopping list prints, downloads as CSV and loads into a POS cart that the cashier reviews (the AI writes nothing). The business assistant uses the same plan feature as the other assistants (`ai.assistants`), and each of its read-only tools also needs the permission and plan feature of the report it reads. "Money available after operating expenses" shows both the period's operating profit and the cash position (cash, bank and e-wallet less supplier and expense bills due within 30 days). |
| 2026-12-06 | Milestone 10 is split: 10a customer accounts, owned aquariums (equipment, livestock, plants, water readings), share grants and shop links, feeding and maintenance reminders, notifications, and the Expo customer app for those; 10b AI identification, the care assistant and compatibility in the app, purchase history and loyalty, and the shop's view of shared aquariums in web-admin. Customers use the same `users` identity as staff (a person without a membership is just a customer); customer-owned rows are keyed by user with owner-only RLS, never by tenant. A customer links to a shop with the shop's code or QR and shares chosen aquariums read-only; the grant is revocable and every shop read is audited; linking to the shop's CRM customer needs the customer's consent. Customers' AI use goes through a linked shop whose plan has the customer-app feature, from that shop's credits with a per-customer monthly cap the shop sets; without a linked shop there is no AI; the rule-based compatibility check is free. |
| 2026-12-06 | Milestone 10b: the shop proposes the link between a linked app customer and its CRM customer record and the customer approves or declines it in the app (either side can end it); once linked, the app shows every past sale of that record at that shop (receipts with lines, returns, points), hidden again if the link ends; loyalty in the app is the balance and history per shop plus a member QR the cashier scans at the POS to attach the customer; customer AI (identification, care assistant, worded compatibility) is off until the shop turns it on in Settings → Customer app with a per-customer monthly cap (suggested 50 credits), and with several linked shops the customer picks the shop per question. |
| 2026-12-06 | Milestone 11 is split: 11a aquarium services, 11b commerce (storefront, orders, delivery, online payments; D-3 is decided at the start of 11b). Services are a new `services` plan feature in Professional and up. Technicians work in a new Expo staff app (`apps/mobile-staff`, technician jobs only for now) that records work, readings, photos and products used offline and syncs when back online, with conflicts flagged. A finished job or a contract period is billed through the till: it becomes a bill waiting at the POS, and the cashier charges it (cash, card, e-wallet or the customer’s credit account), so the BIR invoice, VAT and journals are the POS’s. |
| 2026-12-06 | D-3: online payments use **PayMongo** (hosted Checkout and webhooks) behind the existing gateway interface, so another provider can be added later. Each shop connects its **own** PayMongo account in Settings (keys stored encrypted); money goes straight to the shop and ABOS never holds customer funds. ABOS subscriptions stay on manual invoicing. Milestone 11 commerce is split: 11b public web storefront (`apps/web-storefront`), cart, checkout, payments, pickup and delivery, order handling in web-admin, order tracking; 11c wholesale ordering with price lists and ordering from the customer app. Live animals are sold online for pickup or the shop’s own delivery within zones it sets (never by courier); courier shipping is for dry goods only; only saleable batches are listed, and a species’ legal notes can block a zone. |
| 2026-12-06 | Milestone 11c: a shop invites a wholesale buyer by email from a wholesale customer's CRM record; the buyer signs in or signs up on the storefront and accepts, which ties the account to that record (several buyers per business); signed in, they see their price list's prices. A wholesale order arrives as submitted and holds stock; staff confirm it and may lower quantities before it is paid or charged, then it is prepared and handed over at the till. A buyer whose record has approved credit may order on account (the limit is checked at confirmation and the till charges the account tender at handover); otherwise wholesale orders are paid online or at pickup as retail. The customer app gets native shop screens (catalog, cart, checkout, orders with tracking and push) for linked shops with an online store; PayMongo opens in the in-app browser and returns by deep link. |
| 2026-12-06 | D-6: devices connect to **EMQX**, which asks the ABOS device gateway over HTTP to check each login and topic; devices sign in with a username and a secret (stored hashed, rotatable, revocable) over TLS; client certificates for commercial gateways come later. Milestone 12 is split: 12a sensing (registration and credentials, gateway, MQTT and HTTP telemetry, calibration, rollups and retention, freshness, confirmed alerts with notifications, charts, device status); 12b control (commands with safety limits and acknowledgments, manual override reports, automation rules, remote configuration, firmware versions). Devices are the shop's, on its own tanks, under a new `iot` plan feature in Business and Enterprise with a device limit per plan; customer-owned devices come later. |
| 2026-12-06 | D-12 (Milestone 12b): ABOS controls **lights** (on/off, brightness), **feeders** (dispense portions, with a daily cap) and **pumps** (on/off, with a minimum time between switches); heaters are monitored, not controlled. The only automatic action is a confirmed leak switching the tank's pumps off, set up per tank by a person; every other alert only notifies. Light and feeding schedules are sent to the device as remote configuration and run there, so they keep working offline. Firmware: devices report versions and the shop records the approved version per model; no over-the-air updates through ABOS. |

## Open decisions

Each lists the recommended default. Confirm or change it before the milestone that needs it.

| ID | Question | Recommended | Needed by |
|---|---|---|---|
| D-9 | Hosting and region (for example a Singapore region for Philippine latency) | Decide before the first deployment, by M13 at the latest | M13 |
| D-11 | Launch prices in PHP for each plan, and whether annual billing has a discount | Owner sets them in the control plane before the first paying tenant | Before launch |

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

## Milestone 2: subscriptions and catalog (2026-12-05)

Built:

- **Plans and entitlements (ADR-019):** 18 features and 3 limits defined in `packages/contracts/src/entitlements.ts` and synced to the database. Default plans: Starter (1 branch, 2 warehouses, 3 members), Professional (2, 5, 10), Business (10, 30, 50; the 14-day trial plan), Enterprise (unlimited, plus custom roles). Per-tenant overrides with an optional end date. Subscription state with a 7-day past-due grace. Feature checks in `TenantScope` and in RLS write policies; limit checks in database triggers with an advisory lock (concurrency-safe). New tenants start a trial; sync backfills existing tenants.
- **Control plane (ADR-006, ADR-020):** `platform_staff` granted with `pnpm platform:grant`; MFA required. API `/api/v1/platform/*`: tenants list and detail with usage, suspend and reactivate, edit subscription (manual invoicing), overrides, plans (create, edit entitlements and prices, set the trial plan, archive), support access (read-only, at most 4 hours, audited in the tenant's log), platform audit log. Web `/platform`: tenants, tenant detail, plans, support access, audit log.
- **Catalog:** categories (tree, 11 seeded per tenant from spec §3.2), products with variants (SKU unique per tenant, price in minor units, unit, tax class), barcodes (EAN/UPC validated, in-store EAN-13 generation with prefix 20), branch prices, images in S3 (type checked from the file bytes, 5 MB, 10 per product, signed URLs). Web: products list with search and filters, new product, product detail (variants, barcodes, branch prices, images), categories.
- **Web-admin:** settings › Plan and usage; navigation hides modules the plan lacks; banners for an inactive subscription and for support access; Enterprise notice on custom roles.
- **Database:** migrations 0003 (tables) and 0004 (functions, triggers, grants, policies); 35 tables.

Checked:

- `pnpm test`: 121 tests pass (contracts 7, security 4, database 26, API 79, worker 5).
- `pnpm typecheck` clean; `pnpm depcheck` no violations (135 modules); web build makes 26 routes; Prettier applied.
- Bugs found and fixed while building: Zod 4 `.partial()` keeps field defaults, so a plan PATCH reset fields it did not send (fixed, plus a contract test over every PATCH schema); a plan without a warehouses limit broke tenant creation (every plan must now list every limit); the platform audit policy could show other tenants' platform rows in a tenant's audit log (the tenant audit query now filters by tenant explicitly).

Known limits:

- No online payment, invoices or receipts for subscriptions; staff record payments by hand. Plan prices are not set (D-11).
- Only branches, warehouses and members are metered. Products, AI, devices and storage are not.
- The control plane and catalog pages were checked by typecheck and build only, not in a browser this milestone.
- An image upload over 5 MB gets a generic "too large" error. If a database write fails after the S3 upload, the file is left orphaned (no clean-up job yet).
- Branch and warehouse queries from Milestone 1 rely on RLS without an explicit `tenant_id` filter; add it when those services next change.
- Carried over: no ESLint, no end-to-end suite in the repo, Mermaid diagrams not rendered, no clean-up job for old idempotency keys and outbox rows.

## Milestone 3: inventory and procurement (2026-12-05)

Built:

- **Stock ledger (ADR-021):** `inventory_movements` (insert-only) and `inventory_balances` per variant × warehouse, written only by the SECURITY DEFINER function `app_post_movement()`. It applies weighted average cost, locks the balance row, refuses negative stock (`insufficient_stock`), checks tenant, membership, permission and plan itself, and emits `inventory.low_stock`. Quantities are `numeric(18,3)`, and values are integer minor units. Lots carry expiry dates, and stock is taken first-expiry-first-out. Document numbers come from `app_next_number()`.
- **Inventory:** stock on hand with search and filters, movement history, expiry report, valuation, adjustments (with reasons; posted documents are insert-only), two-step transfers (dispatch, then receive, with shortages written off), stock counts (snapshot, count, post differences), and reorder levels and quantities with a reorder report.
- **Procurement:** suppliers with contacts, terms and performance (on-time rate, fill rate, lead time); supplier prices with one preferred supplier per variant; purchase orders (draft, approval by a separate permission, ordered, partly received, received, closed short or cancelled with a reason); shipments with documents in S3; goods receipts against a PO or standalone, with lots, expiry and landed charges split by value or quantity; supplier invoices (recorded or voided, unique number per supplier); purchase returns that take stock out and record the credit. Payables stay in Milestone 5.
- **Imports:** products, opening stock, suppliers and supplier prices from CSV or XLSX. Preview runs the same writes and rolls back. Every bad row is reported with its row and column, and nothing is written unless every row is valid. Downloadable templates.
- **Web-admin:** Inventory (stock, movements, expiry, valuation, adjustments, transfers, counts, reorder), Suppliers, Procurement (orders, receipts, shipments, invoices, returns), Settings › Import, and a stock card on the product page. Pages hide when the plan lacks the feature.
- **Database:** migrations 0005 (21 tables) and 0006 (functions, append-only triggers, column grants, RLS); 56 tables. Eight permissions with role templates; support staff get `inventory.read` and `procurement.read`.

Checked:

- `pnpm test`: 154 tests pass (contracts 7, security 4, database 29, API 109, worker 5). New: API inventory 13, procurement 10, imports 7; database ledger 3 (direct writes refused, cross-tenant and permissionless posting refused, balance equals sum of movements).
- `pnpm typecheck` clean; `pnpm depcheck` no violations (209 modules); web build makes 48 routes; Prettier clean; `docs/api/openapi.json` regenerated.
- Fixed while building: headers of insert-only documents cannot hold totals written after their movements, so adjustment and return totals are derived from movements and lines; clock-skew tolerance added to two older tests (the Docker database clock runs ahead of the host).

Known limits:

- The new pages were checked by typecheck and build only, not in a browser.
- API gaps found while building the web pages: a shipment does not list its receipts; there is no stock lookup by variant id; the product list does not return variant ids; supplier prices have no currency of their own (the tenant currency is assumed).
- Branch-scoped users cannot transfer to a warehouse they cannot see (RLS). Transfers can be cancelled only as drafts. Lines not counted are skipped when a count is posted.
- Imports assume currencies with 2 decimals.
- Offline POS reconciliation against this ledger is still to design (Milestone 4b).
- Weighted average only; FIFO costing (domain-model §5) is not built.
- `.env.example` has a working-tree change outside this milestone (its two development secrets replaced with random values). It was not committed; the owner decides.
- Carried over from Milestone 2: no ESLint, no end-to-end suite, no clean-up jobs.

## Milestone 4a: POS (2026-12-05)

Built:

- **Setup:** tax and receipt settings (registered name, TIN, VAT registration and rate, senior/PWD discount and rate, enabled payment methods, footer); terminals per branch selling from one of its warehouses, with BIR machine id, serial number and PTU; promotions (percent or amount off each unit, by everything, category, product or variant, minimum quantity, dates, branch).
- **Selling (ADR-022):** item lookup by barcode, SKU or name; the server prices every cart (`/sales/quote`, then `/sales`): branch price, best promotion or a manual discount with `pos.discount`, senior citizen / PWD discount with VAT exemption, VAT breakdown. Split payments recorded with references; change only from cash. Per-terminal invoice numbers from `app_pos_next()`, gap-free and never reset. Stock leaves through the ledger (first expiry first). Every POS write needs an `Idempotency-Key`.
- **After the sale:** receipts as data; voids while the session is open (stock back at the exact value it left at); returns with their own numbers, proportional refunds that add up exactly, restocking at the original cost lot by lot, or no restock for damaged goods.
- **Cash and readings:** cash sessions (float, pay-ins, pay-outs, counted cash at close), X reading per session, Z reading per terminal by invoice and return number with the accumulated grand total. Closing a session waits for sales and voids in flight.
- **Web-admin:** POS home (terminals and sessions), cashier screen (scan or search, cart, SC/PWD, customer, split payments, keyboard shortcuts, change and receipt), cash sessions, sales with void and refund, returns, Z readings, terminals, promotions, Settings › POS with the receipt printer. Receipts print through the browser (58 or 80 mm) or as ESC/POS over WebUSB with a cash-drawer kick, set per device.
- **Database:** migrations 0007 (12 tables) and 0008 (`app_pos_next`, number, void and session guards, `app_post_movement` widened to sales, voids and returns, grants, RLS by branch); 68 tables. Seven `pos.*` permissions; cashiers get `pos.sell`, branch managers all but `pos.manage`, accountants and support `pos.read`.

Checked:

- `pnpm test`: 177 tests pass (contracts 7, security 4, database 30, API 131, worker 5). New: API pos 14 (sessions, pricing, idempotent replay, refused payments and stock without using a number, promotions, senior discount and receipt, services, partial and full refunds at cost, voids, cash drawer and X reading, Z readings and grand total, insert-only records, branch visibility, parallel sales numbered without gaps and never oversold, gateway stub), pricing 8, database pos 1.
- `pnpm typecheck` clean; `pnpm depcheck` no violations (249 modules); web build makes 56 routes; Prettier clean; `docs/api/openapi.json` regenerated.
- The web agent ran the stack and drove headless Chrome at 1366×768: all 14 POS pages loaded, and a full sale (scan twice, promotion applied, cash with change, receipt) completed. Not tried: a real USB printer, cash drawer or scanner, and the browser print dialog's layout.
- Fixed while building: locking reads (`FOR UPDATE`) apply RLS update policies, which hid terminals from cashiers and sales from refunders, so those locks are advisory locks; Postgres has no `min(uuid)`; a sale or void could land in a session being closed, so sessions now take a shared lock for sales and an exclusive one for closing; the web screens counted the senior/PWD discount twice (it is part of `discountTotal`; the contract now says so).

Known limits:

- **For a tax adviser before the first live tenant:** which goods qualify for the senior/PWD discount (the cashier marks them), the definition of the accumulated grand total (net sales after discounts, the VAT exemption and returns), the receipt wording, e-invoicing.
- Offline selling, invoice blocks and the electronic journal came with Milestone 4b. Online sales still refuse to oversell.
- No gateway payments (D-3); `POST /pos/payment-intents` answers `provider_not_configured`.
- No list of returns (`GET /sale-returns`); returns are reached from their sale. The X reading is computed, not stored.
- Z readings print through the browser only, not ESC/POS. On Windows, WebUSB printing usually needs the printer switched to the WinUSB driver (for example with Zadig); otherwise the app falls back to browser print.
- Customers on a sale are text (name, TIN, address); loyalty, customer accounts and wholesale price lists come with Milestone 5. Livestock lines come with Milestone 6.
- Sale list date filters use UTC days, not the branch's time zone.
- Carried over: no ESLint, no end-to-end suite in the repo, no clean-up jobs.

## Milestone 4b: POS offline and hardware (2026-12-05)

Built (ADR-023):

- **Invoice blocks:** terminals marked "sells offline" number every sale from blocks of 500 issued by `app_pos_allocate_block()` from the same counter as online numbers; a new block when fewer than 100 are free. Unused numbers are cancelled by a manager (`pos_number_cancellations`) and automatically when offline selling is turned off. The sale trigger accepts only numbers in a block and not cancelled.
- **Sync:** `POST /pos/offline-sales` (≤50, each sale its own transaction; created, duplicate by `clientUuid`, or rejected with the reason). The till's prices and discount amounts are kept; VAT and senior/PWD are recomputed by the same pricing code (moved to `packages/contracts/src/pos-pricing.ts`), and the sale is refused if the totals differ. The cashier who sold must hold `pos.sell` (and `pos.discount` for manual discounts).
- **Reconciliation queue** (`/pos/exceptions`, `pos.reconcile`, new for admins and branch managers): stock shortfalls (stock taken up to on hand; the ledger never goes negative), late sales into closed sessions, price differences. Settled from stock, as found stock (adjustment, needs `inventory.adjust`), or acknowledged. Open shortfalls block voids and returns. Outbox events `pos_exception.opened` / `pos_exception.resolved` (with cost).
- **Z reading:** an offline terminal's Z ends at the highest synced number and answers `sync_pending` while any number since the last Z is neither on a sale nor cancelled.
- **Electronic journal:** `GET /pos/terminals/:id/e-journal?date=&format=txt|csv` (as printed, 48 columns; CSV per line), archived to S3 after every Z (`e_journal_files`, SHA-256); downloads serve the archive while the day is unchanged.
- **Hardware bridge:** `apps/hardware-bridge` (no dependencies), 127.0.0.1:57700, Host check, allowed origins with Private Network Access, six-digit pairing code (5 min, 5 tries), HMAC-signed print and drawer jobs (60 s window, nonce once), printers on TCP 9100, Windows shares (`copy /b`) or device paths, Windows tray via PowerShell.
- **Web-admin:** offline till on the sell screen (offline pack and queue in IndexedDB, local number claiming that never reuses a number, sync every 30 s offline and 5 min online, 72-hour limit, refused sales with retry or discard, a service worker for `/pos/sell`); reconciliation page; terminals with the offline switch, blocks and cancellations; e-journal downloads on Z readings; receipt printing by browser, WebUSB or bridge, with pairing and test print in Settings › POS.
- **Database:** migrations 0009–0011; 72 tables.

Checked:

- `pnpm test`: 194 tests pass (contracts 7, security 4, database 30, API 143, worker 5, bridge 5). New: API pos-offline 8 (blocks, online numbers from blocks, sync with shortfall, duplicate and refused sales, cashier discount permission, void blocked by a shortfall, late sale, Z `sync_pending` and cancellations, journal and archive, all resolutions, turning offline off), pricing +1, database pos (blocks), bridge 5 (CORS, pairing, signed jobs to a real TCP printer, tampered, stale and replayed jobs, unreachable printer).
- `pnpm typecheck` clean, `pnpm depcheck` clean, web build passes, Prettier clean, `docs/api/openapi.json` regenerated. The bridge binary was started and answered `/status` and refused a foreign Host.
- The web agent checked offline totals against the server's pricing and the WebCrypto signature against the bridge's; it did not run the screens in a browser.

Known limits:

- Not tried in a browser: the offline till, the service worker, reconciliation, e-journal downloads and bridge pairing. Not tried with real hardware: network or shared printers and the drawer through the bridge, the Windows tray.
- The till must open `/pos/sell` online once per device (service worker in production builds only); offline, open it at `/pos/sell?terminal=…`. No session opening, pay-ins, pay-outs or closing offline; no reprint of a queued receipt.
- Offline promotions use the device's date and the last pack. A till that loses unsynced sales holds the next Z until a manager cancels those numbers.
- The stored-journal download button gets the live journal (which serves the archive only while the day is unchanged).
- Paired-till secrets sit in the bridge's configuration file in the Windows user profile.
- The journal format needs the tax adviser too.

## First-run setup (2026-12-05)

Asked by the owner with a database reset. `pnpm db:reset --yes` wipes and migrates the local development database (refuses production, non-local hosts and runs without `--yes`); the dev database was reset on 2026-12-05. `/setup` (web) and `GET|POST /api/v1/setup` create the first super admin (`platform_admin`) with a setup code: `SETUP_TOKEN` in production, otherwise printed in the API log at start-up or when setup is first checked. The account gets the confirmation email; setup stays open until a platform admin has confirmed their email, and a later attempt replaces an unconfirmed one (audited). Platform routes now also require a confirmed email (`email_not_verified`). Migration 0012 (`app_setup_needed`, `app_setup_platform_admin`). Tests: API setup 3. "Admin" is read as the platform super admin; a shop's admin is still whoever creates the shop.

## Milestone 5a: customers, loyalty and credit (2026-12-05)

Built (ADR-024):

- **Customers** (`/customers`, feature `crm`): code `CUS-000001`, person or business, classification, TIN, addresses with one default, marketing consent with timestamp, preferred channel, notes; search by name, code, email, phone or TIN; archive refused while points or a balance remain. At the till: `GET|POST /pos/customers` (lookup with points and credit available, quick add) with `pos.sell`.
- **Loyalty** (`/loyalty/settings`, `/customers/:id/loyalty`): amount per point, point value, optional expiry in months (FIFO), minimum to redeem; earning on sales, the `points` tender, manual adjustments (`loyalty.manage`), reversal on voids and returns. Only `app_post_points()` writes the ledger.
- **Customer accounts** (feature `wholesale`): credit limit, terms and hold (`customers.credit`); the `account` tender with limit checks under a lock; statement and aging per customer and `/receivables/aging`; collections `CR-000001` (`customers.collect`) allocated oldest first or by choice, voids that reopen items; opening balances, debits and write-offs. Only `app_post_account()` writes the ledger.
- **Sales and returns:** sales carry the customer, points earned and redeemed; the invoice customer defaults to the record; voids reverse charge and points; returns refund points first, then the account, then the refund method, and take back earned points in proportion. X/Z readings and receipts show the new tenders and points lines.
- **Price lists** (`/price-lists`, `price_lists.manage`, `wholesale`): prices per variant with volume tiers; a customer's list price replaces the branch price and promotions on that line.
- **Import:** the `customers` kind (opening points, credit limit, terms, opening balance).
- **Permissions:** `customers.read`, `customers.manage`, `customers.credit`, `customers.collect`, `loyalty.manage`, `price_lists.manage` (all for admins; managers read, manage and collect; accountants read and collect). Support staff now also see `customers.read`.
- **Web-admin** (built by a sub-agent, reviewed): Customers module (list, new, detail with profile, addresses, loyalty, account, payments and purchases), price lists, receivables, Settings › Loyalty, Settings › Import customers, the customer on the till (search, quick add, points and account tenders, price-list marks), receipts (browser and ESC/POS), sales list filter and links.
- **Database:** migrations 0013 (tables) and 0014 (functions, guards, RLS); 82 tables.

Checked:

- `pnpm test`: 208 tests pass (contracts 7, security 4, database 30, API 157, worker 5, bridge 5). New: API crm 14 (customers and consent, cashier limits, earning, redeeming with whole points, minimum and balance, voids, points-first returns with proportional reversal, FIFO expiry with its event, archive guard, credit sales within limit, hold and no credit, collections oldest first, overpayment, paid charge not voidable, return credited to the account, payment void, statement and aging, X reading, two concurrent charges against one limit, opening balance and write-off, price-list tiers without promotions, Starter plan gating and tenant isolation, customer import, offline sync refusing points and account). Ledger sums equal balances after each scenario.
- `pnpm typecheck`, `pnpm depcheck` (new rules: crm does not depend on pos, imports, inventory or procurement) and the web build pass; Prettier clean; `docs/api/openapi.json` regenerated (tag `customers`).
- The web agent ran the main flows in headless Chromium against the dev API: loyalty settings, a price list, a new customer, credit and an opening balance, points adjustment, archive refused, a till sale with points, account and cash on a list price, receipt, a refund split, a collection with chosen items and a void, aging. It left a test business in the dev database (slug `m5a-web-mx9ur656`).

Known limits:

- Not tried in a browser: the customer import screen, quick add at the till, 58 mm and ESC/POS output.
- Offline tills sell without customers; points and account payments are refused at sync.
- Aging uses today's open amounts; an "as of" date moves the due-date cut-off only.
- The till shows the Points tender only once the cart has a quote for the customer. Services cannot be put on a price list from the UI (the product picker leaves them out).
- Aquarium profiles, service history and recommendations on the customer wait for Milestones 7, 10 and 11. Journals for sales, collections and points came with Milestone 5b.
- The permission key `price_lists.manage` has an underscore in its module part; the naming test was widened to allow it.
- The dev database had an early version of migration 0014 and was repaired by hand during the session (the 0010 sale guard restored, `sales_customer_guard` added); `pnpm db:reset --yes` gives a clean copy.

## Milestone 5b: finance, the books (2026-12-05)

Built (ADR-025):

- **Chart of accounts** (`/gl-accounts`, feature `finance` on every plan): 65 accounts (codes 1000–7000) and 16 expense categories seeded per tenant by `app_seed_finance()` (a trigger on new tenants; migration 0016 backfilled existing ones). System accounts carry a `system_key` and cannot be archived; a used account keeps its type; balances and account ledgers (`/gl-accounts/:id/ledger`).
- **Automatic journals** (`apps/api/src/finance/posting.ts`), posted in the document's own transaction by `app_post_journal()`: sales (tenders by method, sales, output VAT, cost of sales, loyalty cost), voids, returns, cash session over/short, resolved offline shortfalls, collections and their voids, account entries, loyalty adjustments and expiry, stock adjustments by reason, counts, transfers (through inventory in transit), goods receipts (GRNI, accrued landed costs), purchase returns (GRNI, or a supplier credit against AP once invoiced), supplier invoices (GRNI cleared, PPV, input VAT, AP) and their voids. Pay-ins and pay-outs post nothing.
- **Manual journals** (`/journals`, `journals.post`, `JE-000001`): balanced, in an open month, reversed once; entries from documents are corrected through the document.
- **Month lock** (`PUT /finance/lock`, `periods.lock`): through a past month end; manual journals, expenses and supplier payments dated there are refused (`period_locked`); document entries move to the first open day and keep `original_date`. Reopening is audited. Fiscal year start month in `/finance/settings`.
- **Expenses** (`/expenses`, `expenses.manage`, `EXP-000001`): category mapped to an account, branch, amount with input VAT, paid from a cash, bank or e-wallet account or left as a bill and paid later; a void reverses; receipt photo (JPEG, PNG or WebP, up to 5 MB) in S3.
- **Payables** (`/supplier-payments`, `payables.pay`, `PV-000001`): money plus supplier credits allocated oldest due first or as chosen; a void reopens them; `/suppliers/:id/payables`; `/payables/aging` for suppliers and unpaid bills; an invoice with payments cannot be voided.
- **Trial balance** (`/finance/trial-balance`) by period and branch.
- **Permissions:** `finance.read`, `accounts.manage`, `journals.post`, `periods.lock`, `expenses.manage`, `payables.pay` (admins and accountants get all six; branch managers get `expenses.manage`); support staff see `finance.read`. Journals are readable only with `finance.read` (RLS); the application role cannot insert journal rows.
- **Web-admin** (built by a sub-agent, reviewed):
  - Finance module: journals (detail, reversal and new entry), accounts with ledgers, trial balance with CSV, expenses (receipt photo, pay and void), payables (aging, pay a supplier, supplier payments).
  - A Payables card on the supplier page.
  - Settings › Finance: month lock, fiscal year, expense categories.
- **Database:**
  - Migrations: 0015 (tables), 0016 (functions, guards, RLS, seed) and 0017 (fixes the account guard).
  - The 0017 fix: 0016 declared the account guard SECURITY DEFINER, so its `current_user` check skipped every rule. The new RLS test caught it. 0017 makes the guard run as the invoker, with a definer helper for account activity.
  - 91 tables.

Checked:

- `pnpm test`: 230 tests pass (contracts 7, security 4, database 31, API 178, worker 5, bridge 5).
- New API finance tests (21):
  - Chart and accounts: the seeded chart, adding an account and refusing a duplicate code, system and used accounts kept.
  - Shop documents: opening stock; a sale with VAT, card, cost and points, and its void; a return split; an account tender with a collection and its void; damaged stock; cash short at close.
  - Procurement and payables: a receipt with landed cost; returns before and after the invoice; the invoice clearing GRNI with PPV and VAT; a supplier credit; a payment using the credit; overpaying refused; a paid invoice not voidable; a payment void.
  - Expenses: a paid expense with a receipt photo; a bill paid, then voided.
  - Manual journals and the lock: a balanced entry reversed once; an automatic entry not reversible; lock validation; a manual entry and an expense refused in a locked month; an invoice moved to the first open day.
  - Ledgers and access: the trial balance nets to zero; the ledger's running balance; every entry balanced in the database; audit rows written; cashiers refused; branch managers can record expenses; tenant isolation.
- New database RLS test (1): no direct journal inserts, and system keys kept.
- `pnpm typecheck`, `pnpm depcheck` and the web build pass. Depcheck has a new rule: finance does not depend on pos, crm, inventory, procurement or imports.
- Prettier is clean, and `docs/api/openapi.json` was regenerated (tag `finance`).

Known limits:

- The web screens were typechecked and built but not clicked through in a browser.
- Documents created before Milestone 5b have no journal entries; opening balances are a manual journal (`pnpm db:reset --yes` gives a clean copy in development).
- The loyalty liability is valued at the point value when points move, not revalued later.
- Card and e-wallet settlements to the bank, and expanded withholding tax (EWT), are manual journals.
- The supplier page's Payables card leaves out unpaid expense bills for that supplier (bills in the aging report carry no supplier id). A reason for reopening a month is required by the web form only.
- iPhone HEIC receipt photos are refused; the camera must save JPEG.
- Reports (P&L, balance sheet, cash flow, branch profitability, sales and VAT summaries) are Milestone 5c.

## Milestone 5c: finance reports (2026-12-05)

Built (ADR-026), all `GET /finance/reports/…`, computed on request:

- **Profit and loss** (`profit-loss`, `reports.basic`): revenue, cost of sales, gross profit, operating expenses, operating profit, other income and expenses, net profit; optional branch.
- **Balance sheet** (`balance-sheet`, `reports.basic`): assets, liabilities and equity by subtype at a date; profit for the fiscal year as its own line, earlier profit in retained earnings; the difference is shown (always 0 in tests).
- **Cash flow** (`cash-flow`, `reports.advanced`): direct method, by cause (customers, suppliers, expenses, taxes, other; investments; loans and owner's equity); opening + net change = closing; closing per cash account.
- **Branch profitability** (`branch-profitability`, `reports.advanced`): per branch, Unassigned and total; gross margin; `allocate=true` spreads the unassigned net by revenue share (largest remainder).
- **Sales summary** (`sales-summary`, `reports.basic`, `finance.read` or `pos.read`, visible branches only): by day, month, branch, category or product; gross, discounts, VAT exemption, returns, net, VAT; voids; tenders collected and refunded. Same definitions as the X and Z readings.
- **VAT summary** (`vat-summary`, `reports.basic`): per month, output VAT from sales less returns, input VAT from supplier invoices and expenses, net VAT; the VAT accounts' movement beside it.
- **Comparisons** (previous period, same period last year) on P&L, balance sheet and cash flow need `reports.advanced`. Periods are at most three years.
- **Web-admin** (built by a sub-agent, reviewed):
  - A Reports area in Finance: an index and six report pages, with period presets, compare, branch and grouping filters.
  - CSV downloads and a print layout (A4, black on white, Save as PDF).
  - Plan notices for advanced reports.
  - The sidebar's "Reports" placeholder now opens these reports; users with only `pos.read` see just the sales summary.
  - Account rows link to the ledger with the period.
- No migrations: reports read existing tables (the `(tenant_id, account_id, entry_date)` index on journal lines).

Checked:

- `pnpm test`: 242 tests pass (contracts 7, security 4, database 31, API 190, worker 5, bridge 5).
- New API report tests (12):
  - Date arithmetic: comparison periods and balance-sheet dates.
  - Allocation adds up exactly (largest remainder).
  - Statements: P&L totals and sales returns as negative revenue; the branch filter; last-year columns; the balance sheet balancing, with profit for the year.
  - Cash flow lines, opening and closing; branch profitability with and without allocation.
  - Sales summary by day, product and category, with tenders; the VAT summary agreeing with the ledger.
  - Access: cashiers refused, managers get the sales summary only; period validation; Starter refused cash flow, branch profitability and comparisons; tenant isolation.
- `pnpm typecheck`, `pnpm depcheck` and the web build pass.
- Prettier is clean, and `docs/api/openapi.json` was regenerated.

Known limits:

- The report screens were typechecked and built but not clicked through in a browser.
- Periods before Milestone 5b have no journal entries, so statements for them show only manual journals; the sales and VAT summaries read the documents and do include them.
- The VAT summary covers the whole business (one TIN); branches are not split. BIR forms (2550M/Q, 1601-EQ) are not produced; the summary is their working paper until the tax adviser confirms.
- Livestock profitability (spec §3.11) waits for livestock costing in Milestone 6.
- Reports aggregate on request; if volume grows, monthly balance snapshots can sit behind the same API.

## Milestone 6a: livestock core (2026-12-05)

Built (ADR-027, ADR-028; migrations 0018 and 0019):

- **Species knowledge** (platform, `platform.knowledge.manage` and `platform.knowledge.publish`, new `knowledge` platform role):
  - `/platform/species` CRUD with every spec §3.3 fact group (taxonomy, water type, temperature, pH, hardness, salinity, diet, temperament, adult size, minimum tank, care level, group size, reef safety, compatibility, legal and CITES), and `/platform/knowledge-sources`.
  - Citations per fact group. Publishing refuses facts without a citation (`facts_uncited`), writes an insert-only `knowledge_versions` snapshot and emits `species.published`. Archive and version history are included.
  - Tenants read published species only (`GET /species`, RLS hides drafts). Nothing is seeded (D-8).
- **Tanks** (`/tanks`, `tanks.read` and `tanks.manage`, plan feature `tanks`): per warehouse, with purpose, water type, volume, dimensions and system group. A tank holding heads cannot be retired (`tank_not_empty`).
- **Species listings** (`/livestock/listings`): the tenant's sellable item, either linked to a published species or with its own group and scientific name. It has a size grade, a price and a tax class. Individual tracking is fixed once batches exist.
- **Settings** (`/livestock/settings`): mortality policy (expense or absorb, default expense; needs `accounts.manage`), default quarantine days (14), and per species group days or a waiver.
- **Batches** (`/livestock/batches`, `LB-000001`, idempotent):
  - Opening stock with quantity, total cost, tank, acquired date, supplier and optional individual animals. The journal debits 1220 Livestock inventory and credits opening balance equity.
  - Statuses: quarantine, saleable, on hold, sick, depleted. Changes go through `POST /:id/status` with a reason. Releasing before `quarantine_until` needs `livestock.quarantine.release_early` (`quarantine_not_complete` otherwise). Depleted is automatic.
  - Detail shows movements, status history, animals and positions.
- **Mortality** (`/livestock/mortality`, `MOR-000001`, idempotent):
  - Records quantity, date, tank, cause, observations and the animal for tracked batches. Availability drops in the same transaction.
  - Costing by policy: expense books the weighted-average value; absorb books nothing unless the batch dies out. Journal: Dr 5030 Livestock mortality losses, Cr 1220.
  - A void (`livestock.adjust`, once, with a reason) restores heads, value, animal and status, and reverses the journal on today's date.
  - The list shows totals of heads and booked loss.
- **Ledger:** `livestock_movements` (insert-only) is written only by `app_post_livestock()`. It keeps positions, on-hand, value, status and tracked animals consistent, and INVOKER guards refuse direct changes.
- **Permissions:** `livestock.read`, `livestock.manage`, `livestock.adjust`, `livestock.status`, `livestock.quarantine.release_early`, `livestock.mortality.record`, `tanks.read`, `tanks.manage`, added to the system roles (livestock specialist, breeder, branch manager, inventory manager, technician, accountant, admin).
- **Web-admin** (built by a sub-agent, reviewed): livestock area with tabs (batches, listings, mortality, settings), a new opening batch form, batch detail with status actions and mortality, mortality detail with void, an animal editor, tanks and species screens; the control plane's Species knowledge editor (facts, citations, uncited-fact warnings, publish, archive, versions) and Sources. Knowledge staff without tenant access land on their first area. The sidebar's Livestock and Aquariums entries open these screens.

Checked:

- `pnpm test`: 262 tests pass (contracts 7, security 4, database 32, API 209, worker 5, bridge 5).
- New API livestock tests (19):
  - Curation and publishing, including uncited facts, versions and drafts hidden from tenants.
  - Tanks and retiring a tank with heads.
  - Plans: tanks need the `tanks` feature, which Starter lacks; livestock itself works on Starter.
  - Quarantine: default and per-group days, waiver, early release with and without permission.
  - The spec's guppy example under both policies, including dying out under absorb.
  - Voids.
  - Tracked animals.
  - Access by role, and tenant isolation.
  - The ledger and status events are insert-only.
- Database: the livestock ledger is writable only through `app_post_livestock`, and every livestock table has RLS.
- `pnpm typecheck`, `pnpm depcheck` and the web build pass. Prettier is clean, and `docs/api/openapi.json` was regenerated.

Known limits:

- Livestock cannot yet be received on purchase orders, sold on the POS or moved between tanks, and there are no write-downs: all Milestone 6b. Batches are opening stock until then.
- No species are seeded. Publishing has no second-person review.
- The mortality list totals are summed in the API over at most 100,000 rows.
- `quarantine_until` is cleared when a batch leaves quarantine. The history keeps it in the status events.
- Listings default to the `vat` tax class until the tax adviser confirms how live animals are taxed.
- The new screens were typechecked and built but not clicked through in a browser.
- `GET /livestock/items` has no paging; the sire and dam pickers load every animal of the business. Listing pickers load at most 100 (the new-batch form can search).

## Milestone 6b: livestock trade (2026-12-05)

Built (ADR-029; migrations 0020, 0021 and 0022):

- **Purchase orders and receipts:**
  - A PO or receipt line is a product variant or a species listing. Livestock lines take whole heads and a unit cost, and no lots.
  - A receipt line records heads accepted, rejected and dead on arrival, plus a tank in the receipt's warehouse.
  - Posting creates one batch per accepted line (`origin = 'purchase'`, in quarantine unless the group is waived), valued at goods plus landed cost. Tracked listings get tagged animals (`LB-…-NN`). The journal debits 1220.
  - Dead-on-arrival heads never enter stock. They emit `livestock.dead_on_arrival`, and supplier performance shows their count, rate and value.
  - Supplier returns refuse livestock lines.
- **POS:**
  - A sale line has exactly one stock source: a variant, or a listing with a batch (and an animal when tracked).
  - Without a batch, the server takes the oldest saleable batches at the till's warehouse and splits the line per batch. The cashier may name a batch, a tank or an animal (`GET /pos/livestock-batches`).
  - Non-saleable batches are refused (`batch_not_saleable`), also by `app_post_livestock`. Livestock lines take the shelf price, with no promotions or price lists.
  - Cost of sales is the weighted-average cost; a void writes `sale_void` movements.
  - **Offline:** the pack carries saleable batches. On sync, lines a batch can no longer cover open a `stock_shortfall` exception with the listing and batch. The manager takes the heads from any batch of the listing in that warehouse (`posted_from_stock` with `batchId`) or acknowledges with a note; `stock_found` is refused for livestock.
  - **Returns:** refunded, never restocked. The optional `requarantine` (with a tank) puts the animal into a new quarantine batch (`origin = 'return'`) at its share of the sale cost, through `return_in`.
- **Tank transfers** (`/livestock/transfers`, `LT-`, idempotent, new permission `livestock.transfer`): heads move between tanks of the batch's warehouse. Value and head count are unchanged.
- **Write-downs** (`/livestock/write-downs`, `LW-`, idempotent, `livestock.adjust`): value comes off a batch, booked Dr 5040 Livestock write-downs (new account, seeded and backfilled) and Cr 1220.
- **Ledger:** `app_post_livestock` takes 10 arguments (adds the source line and the destination tank) and checks each new source document and its permission.
- **Reports:** sales by product and category include livestock lines (by listing, or a "Livestock" category).
- **Web-admin** (built by a sub-agent, typechecked and built):
  - Livestock lines on POs and receipts (DOA, tank, batch link), and DOA on supplier performance.
  - The till: batch, tank and animal picker; FIFO; the offline till sells from pack batches.
  - Refunds with "Put back into quarantine"; livestock shortfalls on the exceptions screen.
  - Tank move and write-down lists, details and batch actions; finance labels.

Checked:

- `pnpm test`: 273 tests pass (contracts 7, security 4, database 32, API 220, worker 5, bridge 5).
- New API tests (`apps/api/test/livestock-trade.test.ts`, 11):
  - Receiving with DOA, rejected heads, landed cost and the journal; supplier performance.
  - The batch picker; FIFO split and its cost journal.
  - Refusing quarantined batches and carts the stock cannot cover; batch and tank override.
  - Voids; tracked animals.
  - Returns with and without requarantine, and their journals.
  - Transfers, by permission and across tenants; write-downs and their journal.
  - The offline shortfall settled from a quarantined batch.
- Ledger totals and tank positions match their movements after every step.
- `pnpm typecheck`, `pnpm depcheck` and the web build pass. Prettier is clean, and `docs/api/openapi.json` was regenerated.
- Fixed along the way:
  - An offline sync of a livestock-only sale built an empty `in ()`.
  - The 0009 shortfall check required a variant; 0022 widens it.
  - The circular import between POS sales and exceptions.

Known limits:

- Dead-on-arrival claims are recorded but produce no supplier debit note, and livestock cannot be returned to a supplier.
- There are no shipments or acclimation times on livestock receipt lines.
- The PO/receipt listing picker and the exceptions batch picker need `livestock.read`. A buyer with procurement permissions only sees existing livestock lines.
- The offline pack has no tank per batch, so offline sales cannot name a tank.
- A partial return of a multi-head line values a requarantined animal at the line's average sale cost.
- The new screens were typechecked and built but not clicked through in a browser.
- The dev database got the corrected `app_post_livestock` by hand, because 0021 was edited before commit. A fresh `pnpm db:reset` gives the same result.

## Milestone 7a: aquatic care (2026-12-05)

Built (ADR-030; migrations 0023 and 0024):

- **Water profiles** (global knowledge, control plane `/platform/water-profiles`): curated like species, with a source per range before publishing and versions in `knowledge_versions`. A tank points at a published profile (`profileId`).
- **Effective ranges** (`GET /tanks/{id}/water`): species ∩ profile per parameter, a conflict flag when they do not overlap, per-tank overrides (`PUT /tanks/{id}/water-ranges`, `tanks.manage`), and the latest values judged now. Without knowledge there is no reference range.
- **Water tests** (`tanks.maintain`): several parameters at once, optionally on every tank of the system group. Readings are stored with their range and evaluation; values out of range emit `water.out_of_range`; a test can be voided once.
- **Maintenance:** schedules (`tanks.manage`), work records (`tanks.maintain`) that move the schedule, voids that move it back, a due list, and readings taken with the work.
- **Health** (feature `health`; `health.read`, `health.record`, `health.treat`):
  - Observations (`HO-`).
  - Treatments (`TR-`) of batches or a whole tank put them in `sick`; a batch has at most one active treatment.
  - Doses are recorded as given. From stock they post through `app_post_movement` (`treatment_use`) and `app_post_livestock` (`treatment_cost`, split by live heads), with a journal Dr 1220, Cr inventory (source `treatment_dose`).
  - Closing records the outcome and returns batches to their previous status.
- **Insights:** `GET /health/mortality-analysis` and `GET /care/overview`.
- **Web-admin** (built by a sub-agent; typechecked and built): tank detail with water and maintenance tabs; the Care area (overview, observations, treatments with doses and close, mortality analysis); a health card on batch pages; water profiles in the control plane.
- Members with only `tanks.maintain` can now read tanks.

Checked:

- `pnpm test`: 287 tests pass (contracts 7, security 4, database 32, API 234, worker 5, bridge 5).
- New `apps/api/test/care.test.ts` (14 tests):
  - Profile citations and drafts.
  - Ranges by intersection, conflict and override; tanks without knowledge.
  - System-group tests, out-of-range events and voids.
  - Maintenance moving and restoring schedules.
  - Observations; treating a whole tank.
  - Doses into the cost pool with an exact split and journal; a dose beyond stock is refused.
  - Deaths since the start, and closing.
  - Mortality analysis, care overview, permissions and another tenant.
- Both ledgers match their movements after the dose steps.
- `pnpm typecheck`, `pnpm depcheck` and the web build pass. depcheck has a new rule: aquatic-health does not use pos, procurement, imports, crm or platform.
- Prettier is clean, and `docs/api/openapi.json` was regenerated.
- Two tests were updated: support access now includes `health.read`.

Known limits:

- Doses cannot be voided; correct a mistake with a stock adjustment and a write-down.
- Observations have no photos, and there are no custom water parameters.
- Events (out of range, severe observations) are emitted but not delivered until notifications exist. There is no overdue-maintenance event (no scheduler yet).
- A treatment links its observation to the batch's observation list; there is no single-observation page.
- Batch pickers in the Care screens need `livestock.read`.
- The new screens were typechecked and built but not clicked through in a browser.

## Milestone 7b: breeding (2026-12-05)

Built (ADR-031; migrations 0025 and 0026):

- **Broodstock:** the `broodstock` batch status (never saleable; leaving it needs a reason). `POST /breeding/broodstock` (`BA-`) sets heads or tagged animals aside into a new broodstock batch with their share of value (`broodstock_out` / `broodstock_in`, no journal).
- **Pairs** (`BP-`): a tagged sire and dam, or a spawning group of broodstock batches; edit, retire, performance figures.
- **Fry batches** (feature `breeding`; `breeding.read`, `breeding.manage`, `breeding.costs`, `breeding.release`):
  - `POST /breeding/events` records a spawn (`SP-`) of eggs or live-born fry and starts a fry batch (`FB-`).
  - Hatching, stages, losses, recounts, tank moves and growth records go through the insert-only `fry_batch_entries`, checked and summed by the `app_fry_entry` trigger.
  - Cost pool, value in 1230 `breeding_wip`: feedings from stock (`breeding_use`, journal source `fry_feeding`); direct costs paid from cash or bank, or allocated from an expense account, voidable once (`fry_cost`); the fry share of treatment doses (treatments can now name fry batches, and a tank treatment covers the fry batches in it).
  - Releases (`FR-`) create bred livestock batches with round(pool × heads ÷ count), saleable, or in quarantine when the new `bredQuarantine` setting is on; tracked listings get tagged animals with the pair's sire and dam as parents (journal `fry_release`, Dr 1220, Cr 1230).
  - Closing writes off the heads left and books the rest of the pool as 5050 `breeding_loss` (journal `fry_batch`). A batch closes by itself when nothing is left.
- **Report:** `GET /breeding/report`: hatch and survival rates, pool costs, cost per released head, and sales of released offspring (revenue, cost of sales, gross profit), per pair and per fry batch.
- Livestock batch pages show where a batch came from (`setAsideFrom`, `bredFrom`).
- **Web-admin:** `/breeding` (fry batches with every action, costs with voids, feedings, growth, releases, the ledger), spawn form, pairs list and detail, register pair, broodstock set-aside, breeding report with CSV and print. Also: broodstock in batch status actions, fry batches in the treatment form and pages, the bred quarantine setting, labels and links for the new sources.

Checked:

- `pnpm test`: 302 tests pass (contracts 7, security 4, database 32, API 249, worker 5, bridge 5).
- New `apps/api/test/breeding.test.ts` (15 tests):
  - Broodstock set-aside by heads and by tagged animal, never from quarantine.
  - Pairs and groups.
  - Spawns through hatching, stages, losses, recounts, moves and growth, with auto-closing when no eggs hatch.
  - Feed from stock, paid and allocated costs, a void, and a tank dose shared with a fry batch, each with its journal.
  - Partial releases, saleable and quarantined; closing with a breeding loss.
  - The report, permissions, the plan and another tenant.
  - Each step checks that both ledgers equal their entries and that account 1230 equals the sum of the pools.
- `pnpm typecheck`, `pnpm depcheck` (new rules: breeding builds on the ledgers; only aquatic-health uses breeding) and the web build pass. `docs/api/openapi.json` was regenerated.
- Updated tests: 70 seeded accounts (was 68); support access includes `breeding.read`.
- Two fixes found by the tests went into migration 0026 before it was committed: the column grant for the new batch source columns, and the batch insert guard now allows a new `broodstock` batch when it is set aside from another.

Known limits:

- Spawns cannot be voided; close a mistaken fry batch with a reason (its pool becomes a breeding loss).
- A fry batch is in one tank at a time.
- Feedings are not linked to tank feeding schedules.
- Report revenue does not deduct returns of offspring.
- Journal entries for feedings, costs and releases name the fry batch in the memo but have no link of their own.
- The new screens were typechecked and built but not clicked through in a browser.

## Milestone 8a: AI foundation (2026-12-05)

Built (ADR-032; migrations 0027 `vector` extension, 0028 tables, 0029 functions, triggers and RLS):

- **Gateway** (`packages/ai-sdk`, new):
  - `AnthropicProvider`: structured output from a Zod schema, validated with the same schema; refusals, cut-off and invalid output reported with the usage still billed; server-side fallback models priced per iteration.
  - `VoyageProvider`: batches of 128, 1024 dimensions.
  - `MODEL_PRICES`; cost in integer micro-dollars, rounded up.
  - `ModelGateway` and `gatewayFromEnv` (`ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `VOYAGE_API_KEY`, `VOYAGE_MODEL`). No key: `provider_not_configured`.
- **Credits and the log:**
  - The `ai_credits` plan limit: Starter 0, Professional 2,000, Business 10,000, Enterprise 50,000; plans made in the control plane start at 0. One credit is US$0.01. The month is the calendar month in the business's time zone.
  - `AiRunner`: `clearIn` checks the provider, the platform switch, the business switch, the plan feature and the credits; the call runs outside the transaction; `recordIn` logs it.
  - `ai_requests` and `ai_feedback` are insert-only (no update or delete).
  - Routes: `GET /ai/usage`, `GET` and `PATCH /ai/settings`, `GET /ai/requests` (own requests, or all with `ai.usage.read`), `POST /ai/requests/:id/feedback`.
- **Proposals:**
  - `ai_proposals` (`AP-`, 14-day expiry computed on read), created by features through `ProposalsService.createIn`. The payload must pass the action's own schema.
  - `POST /ai/proposals/:id/confirm` (optionally corrected) runs `PurchaseOrdersService.createIn` with the confirmer's `procurement.manage` and the `procurement` feature. A trigger allows a single decision, from pending, by the person deciding.
  - Also list, get and reject. The first kind is `purchase_order.draft`.
- **Knowledge:**
  - Business documents (`/knowledge/documents`, feature `ai.documents`, `knowledge.documents.read` and `.manage`), versioned when the text changes.
  - Every species publish (and `POST /platform/ai/knowledge/reindex`) writes a global document with the published facts, a line naming the facts not published, and the sources.
  - Chunks of about 1,200 characters, each with a `tsvector` and `vector(1024)` (HNSW).
  - The worker's embedder (`apps/worker/src/embeddings.ts`) embeds pending chunks, charges each call to its business (global documents are platform cost), and re-embeds when the model changes.
  - `GET /knowledge/search`: words plus meaning, fused by reciprocal rank. It falls back to words only, with the reason, when AI is off, credits are used up, the provider is missing or fails, or under support access.
- **Compatibility:**
  - `evaluateCompatibility` in `packages/contracts`. Pair checks: water type, temperature, pH, hardness, salinity, temperament, predation, reef safety, plants. Per subject: tank water, tank size, group size.
  - `POST /livestock/compatibility` (feature `livestock.basic`; `livestock.read`, `livestock.manage` or `tanks.read`) takes species, the business's listings and a tank with its current livestock, and cites exactly the facts used.
  - No model call and no credits.
- **Evaluation:**
  - `evals/compatibility-rules.json`: 21 cases on made-up fixture profiles that are labelled as not species knowledge; threshold 1.0.
  - `apps/api/src/ai/evals.ts`; `pnpm ai:evaluate [suite] [--record]` stores runs in `ai_evaluations` (owner role).
- **Control plane:** `platform.ai.manage` (platform admins). `GET /platform/ai` shows providers, models with prices, features, this month's usage (UTC) by business, and the index. Also `PATCH /platform/ai/features/:feature` (on/off, model, effort), `GET /platform/ai/evaluations` and the reindex route.
- **Permissions:** `ai.usage.read`, `ai.settings.manage`, `ai.proposals.read`, `knowledge.documents.read`, `knowledge.documents.manage`, added to the system roles. New errors: `ai_disabled`, `ai_credits_exhausted`, `ai_refused`, `ai_output_invalid`, `ai_provider_error`, `proposal_not_pending`.
- **Web-admin:**
  - Settings › AI: the switch, the credit meter, usage by feature, and the request log with ratings.
  - `/ai/proposals`: the inbox, and a detail page with a readable purchase order and confirm or reject.
  - `/knowledge`: search with sources, the documents list, new, view, edit, and archive or restore.
  - Livestock › Compatibility.
  - Control plane › AI.
  - Nav entries for Knowledge and AI proposals.
- `.env.example` lists the AI variables (commented out). dependency-cruiser has two new rules: `ai` confirms only through the owning module, and only knowledge and the control plane use `ai`.

Checked:

- `pnpm test`: 352 tests pass (ai-sdk 11, contracts 12, security 4, database 32, API 278, worker 10, bridge 5).
- New `apps/api/test/ai.test.ts` (26 tests), using a deterministic fake embedding provider. It covers:
  - Credits from the plan, and the business switch with its audit row.
  - Documents: permission, plan, isolation from another business, versioning and re-chunking.
  - Search by words, by meaning and both, with the query logged and businesses kept apart.
  - Fallbacks on provider failure, when credits are used up and when the platform switch is off.
  - Archived documents hidden from search.
  - The request log (own requests versus all) and feedback (once, own only).
  - Insert-only log tables.
  - Proposals: schema validation, visibility, confirming with a correction into a draft PO, confirming twice, permission, rejection, expiry.
  - Species publish writing global documents.
  - Compatibility: conflicts, unknowns, tank checks, permission.
  - The control plane: access, the feature switch, model refusal for an embedding feature, reindex.
  - A server with no providers.
- New `apps/api/test/evals.test.ts` (3): the suites pass, a wrong expectation fails, and a recorded run shows in the control plane.
- New `apps/worker/test/embeddings.test.ts` (5) and `packages/contracts/test/compatibility.test.ts` (5).
- Updated tests: support access now includes `ai.proposals.read`, `ai.usage.read` and `knowledge.documents.read`; a control-plane plan must state `ai_credits`. The API test harness now uses an empty gateway by default, so tests never reach a real provider whatever keys the environment has.
- `pnpm typecheck`, `pnpm depcheck`, `pnpm ai:evaluate` (21/21) and the web build pass. `docs/api/openapi.json` was regenerated (19 new routes).
- One fix found by the tests went into migration 0029 before it was committed: the insert-only triggers on `ai_requests` and `ai_feedback` now refuse deletes as well as updates. The local development database was given the same two triggers by hand, because it had already applied the earlier text.

Known limits:

- The credit cap is soft: requests already running when it is reached can take the month slightly over.
- No tenant feature calls a language model yet. Identification and model-worded compatibility explanations are 8b, so the Anthropic adapter is tested only against a fake HTTP server.
- Documents are plain text only (no PDF or Word extraction).
- The compatibility thresholds are rules of thumb that knowledge staff should review. Territoriality, diet competition and bioload are not checked, because the species record does not hold those facts.
- Control-plane monthly totals use the UTC month; each business is metered in its own time zone.
- One embedding model for the whole platform, set in the environment; changing it re-embeds everything.
- The new screens were typechecked and built but not clicked through in a browser.

## Milestone 8b: AI identification (2026-12-05)

Built (ADR-033; migrations 0030 tables, 0031 triggers, grants, RLS and the purge function):

- **Photos:**
  - `POST /identification-photos` (raw body, JPEG, PNG or WebP, at most 10 MB): the type is checked from the bytes, then the photo is re-encoded with sharp (upright, at most 1568 px, JPEG, no metadata; under 200 px refused). The shared helper is `apps/api/src/common/photos.ts`.
  - `ai_photos`: 24-hour expiry until used, 90 days from upload once used. A trigger allows only one link to an identification; rows are never deleted.
  - The worker's new clean-up loop (`apps/worker/src/photos.ts`) claims expired photos with `app_ai_photos_claim` and removes their files. The worker now reads the `S3_*` settings.
- **Identification:**
  - `POST /species/identify`: new permission `ai.identify` (admin, branch manager, livestock specialist, technician, breeder; not cashier), plan feature `ai.identification`, AI feature `identification`, prompt `identify-v1`.
  - One to four of the caller's own unused photos, optional origin, tank or water type, and notes.
  - `finalizeIdentification` (`packages/contracts/src/identification.ts`) ranks the candidates and decides likely, uncertain or not identified. It attaches published knowledge with citations, warns on a water-type mismatch, and removes health and medication text.
  - Stored insert-only in `ai_identifications`. `GET /identifications` (own; `scope=all` with `ai.usage.read`) and `GET /identifications/:id`. Feedback goes through the request log.
- **Batch photos:** `livestock_photos`.
  - `GET` and `POST /livestock/batches/:id/photos` (upload with an optional caption).
  - `POST .../photos/from-identification` makes a copy that does not expire.
  - `DELETE /livestock-photos/:id`.
  - At most 50 per batch.
- **Compatibility explanations:** `POST /livestock/compatibility/explain` (AI feature `compatibility_explanation`, prompt `explain-v1`). The rules run first. `explanationProblems` refuses an answer that changes the verdict, cites a check that does not exist, leaves out a conflict (or missing knowledge when the verdict is `insufficient_information`), or mentions health or medication.
- **Evaluation:**
  - `evals/identification-recorded.json` (14 cases) and `evals/compatibility-explanation-recorded.json` (11) run in `pnpm test` and `pnpm ai:evaluate`.
  - `evals/identification-live.json` with `evals/photos/README.md` runs with `pnpm ai:evaluate --live` (`EVAL_MODEL`, default `claude-opus-5-5`). It reports top-1, top-3, confident errors, Brier score and cost, and needs 20 cases. It has none yet.
- **Code layout:** these are livestock features (`apps/api/src/livestock/identification.ts`, `photos.ts`, `compatibility.ts`). A new dependency-cruiser rule lets `livestock` import only `ai/runner.ts`. New error `photo_unavailable`. New dependencies: `sharp` (API) and `@aws-sdk/client-s3` (worker).
- **Web-admin:**
  - "Identify fish" in the nav.
  - `/ai/identify`: photos upload as they are chosen, with origin, tank or water type, and notes.
  - `/ai/identifications`: mine or everyone's, a status filter, load more.
  - `/ai/identifications/[id]`: candidates with confidence bars, look-alikes, published facts and sources or "no published knowledge", limitations, feedback, and keeping a photo in a batch.
  - A Photos section on the batch page.
  - "Explain in plain words" on Livestock › Compatibility, which also accepts `?species=<id>`.
  - Plain-language AI errors in `lib/ai.ts`.

Checked:

- `pnpm test`: 374 tests pass (bridge 5, ai-sdk 11, contracts 12, security 4, database 32, API 299, worker 11).
- New `apps/api/test/identification.test.ts` (17), using a scripted `FakeLanguage`. It covers:
  - Metadata stripped from stored and model-bound photos, resizing, bad, tiny and mistyped files, permission and plan.
  - Ranking, knowledge matching with citations, unknown species, look-alikes linked to published species, water-type warnings, scaled confidences.
  - Removal of health text, no aquatic life.
  - Invalid and refused answers logged with their cost, the photo still usable afterwards, and a photo used only once.
  - Isolation between people and businesses, list paging, insert-only identifications, feedback.
  - Batch photos (copy, upload, permissions, delete), expiry and the claim function, the photo guard trigger.
  - Explanations: accepted; refused for a changed verdict, a missing conflict, an unknown check or medication; permission; the business switch.
- `apps/api/test/evals.test.ts` (+2): the new suites can fail, and the live runner is scored with the fake model. New `apps/worker/test/photos.test.ts` (1). `ai.test.ts` lists the two new AI features.
- `pnpm typecheck`, `pnpm depcheck` (no violations), `pnpm ai:evaluate` (21/21, 14/14, 11/11; `--live` skips without a key) and the web build pass. `docs/api/openapi.json` regenerated (9 new routes).
- The web agent drove headless Chrome against the running dev stack:
  - It loaded the nav entry, the identify page (photo upload and thumbnail; Identify shows the clean "no AI provider" message), the empty list, a not-found result, and batch photos (upload, show, delete), plus Explain on the compatibility page (the provider message, with the rules' result kept).
  - Not checked, because there is no AI key and no published species in the dev database: a real result page, a worded explanation, the "from identification" badge, `?species=` with a real species.
  - It left test data in the development database: users and businesses whose slugs start with `m8b-web-`.

Known limits:

- Model accuracy is unmeasured: the live suite has no photos. Add licensed, labelled photos to `evals/photos/` (see its README) and run `pnpm ai:evaluate identification_live --live`.
- No real Anthropic call has been made from ABOS yet; the adapter and both prompts are tested only with fakes.
- The health-text filter is a word list. It can drop a harmless sentence, and a reworded claim could pass it (the prompts forbid such claims too).
- Knowledge is matched by exact scientific name; synonyms and genus-only answers find nothing.
- No video, no HEIC, no alias `POST /ai/fish-identification`.
- A file whose removal fails during clean-up stays orphaned in the bucket (its row is marked deleted and it is never shown); product images still have no clean-up job.
- Refused and invalid model answers use credits, because the provider bills them.

## Milestone 9a: AI care and health assistants (2026-12-05)

Built (ADR-034; migrations 0032 tables, 0033 triggers, grants, RLS, the delete and purge functions and the proposal kind):

- **Contracts:** `packages/contracts/src/assistants.ts` holds the model answer schemas (`modelCareAnswer`, `modelHealthAssessment`), the rules (`finalizeCareAnswer`, `finalizeHealthAssessment`, `escalationFloor`, `observationProposal`, `MEDICATION_TEXT`, `DEFINITIVE_TEXT`), the limits (180 days, 40 messages, 6 turns of history, 2,000 characters), and the request and view schemas. New AI features `care_assistant` (language) and `health_assistant` (vision). New plan feature `ai.assistants` (Professional and Business). New permission `ai.assist`, given to every role that has `ai.identify`. New proposal kind `health_observation.record` (permission `health.record`, feature `health`).
- **Database:** `ai_conversations` (owner-only RLS, expiry trigger, at most 40 messages) and append-only `ai_messages`. `ai_photos.message_id` links a photo to a question (once). `app_ai_conversation_delete` and `app_ai_conversations_purge` expire the thread's photos as well. The proposal guard checks `health.record` for the new kind.
- **API** (`apps/api/src/assistants/`, a new module that nothing imports):
  - `POST /assistant-photos`.
  - `POST /assistant/conversations` (first question), `GET /assistant/conversations` (own threads, cursor), `GET /assistant/conversations/:id`, `POST /assistant/conversations/:id/messages`, `DELETE /assistant/conversations/:id`.
  - Each question: a check transaction, a question embedding (logged as `knowledge_search`), then `AiRunner.run` with prompts `care-v1` or `health-v1`. The answer, the question, photo links, any proposal and the audit row are written together afterwards.
  - Sources: knowledge passages via `retrievePassages` in `knowledge/documents.ts` (context species first, then words and meaning fused), records the person may read (`assistants/context.ts`, water through the new `tankWaterView`), photos, and the question.
  - Confirming `health_observation.record` calls the new `ObservationsService.recordIn`.
- **Worker:** `apps/worker/src/conversations.ts` purges expired threads on the photo clean-up interval.
- **Evaluation:** `evals/care-assistant-recorded.json` (10 cases) and `evals/health-assistant-recorded.json` (14), in `pnpm test` and `pnpm ai:evaluate`.
- **Web-admin:**
  - "AI Assistant" in the nav now goes to `/ai/assistant` (plan feature and `ai.assist`).
  - `/ai/assistant`: choose care or health, an optional tank, batch and (care) species, the question and (health) photos; your threads with load more. Reads `?assistant=`, `?batch=` and `?tank=`.
  - `/ai/assistant/[id]`: the questions and answers. The care view shows cited statements and missing knowledge. The health view shows escalation, signs, environment, possibilities, next observations and what would help. Sources are listed with links to the record. The page also shows the proposal link and status, feedback, follow-ups (up to 40 messages) and delete.
  - "Ask the health assistant" on the batch page.

Checked:

- `pnpm test`: 387 tests pass (bridge 5, ai-sdk 11, contracts 12, security 4, database 32, API 311, worker 12).
- New `apps/api/test/assistants.test.ts` (10), using a scripted `FakeLanguage`. It covers:
  - Cited care answers.
  - Statements dropped for missing or question-only citations or medication text.
  - Follow-ups with history.
  - Threads private from colleagues (even with `ai.usage.read`) and from other businesses.
  - Photos refused for care, species refused for health, invalid and refused answers logged.
  - Health photos and water sources, escalation raised by a severe observation and by a death.
  - The observation proposal: a cashier gets 404, an inventory manager 403, and a technician confirms with a corrected count.
  - Insert-only messages, deletion that expires photos, and the purge.
- New `apps/worker/test/conversations.test.ts` (1). `ai.test.ts` lists the two new AI features.
- `pnpm typecheck`, `pnpm depcheck` (three new rules, no violations), `pnpm ai:evaluate` (21/21, 14/14, 11/11, 10/10, 14/14) and `pnpm --filter @abos/web-admin build` pass. `docs/api/openapi.json` regenerated (6 new routes).
- The web pages were not driven in a browser this session; without an AI key a question returns the "no AI provider" message.

Known limits:

- No real model call has been made; both prompts are tested only with recorded answers.
- The medication and definitive filters are word lists: they can drop a harmless sentence, and a reworded claim could pass (the prompts forbid both).
- Health possibilities come from the model's general knowledge and must cite only the evidence they rest on, not a knowledge passage about the condition.
- Meaning search finds only passages the worker has embedded; without credits or embeddings retrieval is words only.
- Each question logs two requests (embedding and answer); refused and invalid answers use credits.
- No customer access (Milestone 10), no aquarium consultant or business assistant (9b), no `/ai/fish-health-assessment` alias, no streaming of answers.
- The development database had the `ai_proposals_kind_check` constraint patched by hand during development; `pnpm db:reset --yes` gives a clean copy from the migrations.

## Milestone 9b: AI aquarium consultant and business assistant (2026-12-06)

Built (ADR-035; migration 0034 adds `ai_conversations.branch_id` and allows the two new kinds, with a CHECK that only consultant threads name a branch and only care and health threads name a tank or batch):

- **Contracts:**
  - `consultant.ts`: the model plan schema, `finalizeConsultantPlan` (real C/L lines only, merged, sections forced, no medication, every price, total, stock status and budget difference computed), `withCompatibility`, `consultantCsv`.
  - `business-assistant.ts`: `BUSINESS_TOOLS` (six tools with permissions, plan features and report links), `validateToolCalls`, result schemas, `formatFigure`, `unsupportedFigures` and `finalizeBusinessAnswer`.
  - `assistant-threads.ts`: the request and view schemas moved out of `assistants.ts`, now with `branchId`.
  - New AI features `aquarium_consultant` and `business_assistant` (language, plan feature `ai.assistants`); source kinds `catalog` and `result`.
- **API** (`apps/api/src/assistants/`):
  - `threads.ts`: shared thread helpers (`saveTurn`, history, loading, embedding).
  - `catalog.ts`: catalog sources (60 products, 40 listings, by words in the question; branch price and stock).
  - `consultant.ts`: `ConsultantService` (prompt `consultant-v1`).
  - `analytics.ts`: the six tools as SQL under the person's RLS context.
  - `business.ts`: `BusinessAssistantService` (prompts `business-plan-v1` and `business-v1`).
  - `assistants.ts` dispatches by kind; consultant and business threads refuse photos, tanks and batches.
  - `livestock/compatibility.ts` exports `compatibilityIn`, which takes a planned tank.
  - No new routes: the same `/assistant/conversations` endpoints take `assistant: consultant | business` and `branchId`.
- **Evaluation:** `evals/consultant-recorded.json` (10) and `evals/business-assistant-recorded.json` (11).
- **Web-admin:**
  - `/ai/assistant` offers all four assistants: a branch picker for the consultant, and example questions for the business assistant.
  - The thread page shows the plan view: compatibility verdict, shopping list by section with stock badges, totals and budget, setup and maintenance. It also shows the business view: statements with result tables and report links.
  - `/ai/plan/[id]/[messageId]` prints the plan on A4.
  - "Download CSV" and "Load into POS" (with `pos.sell`) use `lib/pos-draft.ts`. The till loads the draft once, looks every item up and prices it again, and shows a notice to review it.

Checked:

- `pnpm test`: 394 of 396 pass (bridge 5, ai-sdk 11, contracts 12, security 4, database 32, API 318 of 320, worker 12). Neither failure comes from this milestone's code:
  - `pos-offline` "keeps the electronic journal…" fails because the Docker Postgres clock runs about 1.6 s behind Windows. The test stamps offline sales with the host time, so a sale sorts after the Z reading. It is sensitive to clock skew.
  - `care` "counts deaths since the start…" failed once and passed when rerun alone.
  - The identification ordering test also flaked once earlier in the session.
- New `apps/api/test/consultant-business.test.ts` (7):
  - Consultant: a plan priced from the catalog (total, budget over, stock statuses) with a not-recommended compatibility verdict; a follow-up.
  - Consultant refusals: batch 400, invisible branch 404, cashier 403, photos 400.
  - Business assistant: profitability with an unsupported figure removed; cash, restock and supplier tools.
  - A technician is offered only the tools it may use.
  - Another business sees no rows; the cashier gets 403.
- `pnpm typecheck`, `pnpm depcheck` (no violations), `pnpm ai:evaluate` (all seven suites at 1.000, the new ones 10/10 and 11/11) and `pnpm --filter @abos/web-admin build` pass. `docs/api/openapi.json` regenerated.
- The web pages were not driven in a browser this session.

Known limits:

- No real model call has been made; the three new prompts are tested only with recorded answers.
- The consultant's summary, setup and maintenance statements are not checked for figures. Only the business assistant's statements are.
- Catalog ranking is by words in the question, not by meaning. An item described differently may not be offered.
- Supplier price comparison uses received unit costs without landed cost.
- Batch mortality is deaths over heads received in the period.
- Each business question costs up to two model calls (planner and answer), plus the embedding.
- The POS draft lives in the browser tab's session storage only.
- The Docker clock skew makes the e-journal test flaky. Restarting Docker Desktop resyncs the VM clock.

## Milestone 10a: customer ecosystem core (2026-12-06)

Built (ADR-036, which implements ADR-008; migrations 0035 tables and 0036 security):

- **Contracts:**
  - `customer-app.ts`: aquariums, equipment, inhabitants, water tests and maintenance; link codes (`LINK_CODE_ALPHABET`, `formatLinkCode`, `linkShopUrl`); shop links and shares; reminders with `nextReminderDue`, `zonedInstant` and `zonedDate`; notifications and push devices; the shop's views; `CUSTOMER_LIMITS`.
  - `care.ts` now exports `combineRanges` and `SPECIES_RANGE_FACTS` (moved from `tanks/water.ts`, shared with customer aquariums).
  - Permissions `customer_app.manage` (admin) and `customer_aquariums.read` (admin, branch manager, technician); errors `shop_code_invalid`, `shop_already_linked`, `link_not_active`, `customer_limit_reached`. The existing `customer_aquariums` plan feature (Professional and Business) gates the shop side.
- **Database:**
  - 13 tables. Customer-owned, with owner-only RLS and composite foreign keys to the aquarium and owner: `customer_aquariums`, `customer_aquarium_equipment`, `customer_aquarium_inhabitants`, `customer_water_tests`, `customer_water_readings`, `customer_maintenance_logs`, `customer_reminders`, `user_notifications`, `push_devices`. Shop side: `customer_app_settings`, `customer_shop_links`, `aquarium_share_grants`, `aquarium_share_reads` (insert-only).
  - Functions:
    - `app_aquarium_shared`, `app_shop_accepts_links`, `app_shop_by_link_code` and `app_my_linked_shops`.
    - Guard triggers on links and grants: links go from active to ended only; ending one revokes its shares and, when the shop ended it, notifies the customer.
    - The worker's `app_customer_reminders_due`, `app_customer_reminder_fire`, `app_push_device_disable` and `app_user_notifications_purge` (90 days); they refuse callers with a user context.
    - `app_push_device_register`.
  - `app_my_permissions` is redefined so platform support never gets `customer_aquariums.read`, and the read helpers and policies also require a real membership.
- **API** (`apps/api/src/customer-app/`, tag `customer-app`; every route is in the OpenAPI document):
  - `CustomerScope` (signed-in user, no tenant; `verified` for linking and sharing).
  - `/me/aquariums`: CRUD, plus equipment, inhabitants (with `removedOn`), tests, maintenance, shares.
  - `/me/shops`: lookup, link, unlink. Also `/me/share-access` and `/me/species`.
  - `/me/reminders`: done marks a maintenance reminder by logging the task.
  - `/me/notifications` (with `/read`) and `/me/push-devices`.
  - Shop side `/customer-app/settings`, `settings/code`, `customers`, `customers/:linkId` (end a link), `aquariums/:id` (a read that writes the access log and an audit row).
  - `searchPublishedSpecies` extracted from `knowledge/species.ts` for the app's species search.
- **Worker:** `reminders.ts` fires due reminders every `REMINDER_INTERVAL_MS` (60 s) into notifications and, with `PUSH_PROVIDER=expo`, Expo push (chunks of 100, `EXPO_ACCESS_TOKEN` optional; `DeviceNotRegistered` disables the device). It also purges old notifications.
- **Customer app** (`apps/mobile-customer`, Expo SDK 58.1, React Native 0.88, expo-router):
  - Accounts: sign-in and registration. Accounts with MFA are told to use the web.
  - Aquariums: list and detail, with water ranges and evaluations, livestock and plants (species search), equipment, recent tests and maintenance, and shares. Forms for new and edit, water test, maintenance, equipment and livestock; delete.
  - Shops: share with a linked shop; link a shop by typed code, QR scan (expo-camera) or the `abos-customer://link-shop?code=…` app link; the access log.
  - Reminders: list, new, done, pause and delete.
  - Inbox with unread count and mark read.
  - Account: email confirmation status and resend, push registration, sign out.
  - The refresh token is kept in SecureStore. A tapped notification opens its aquarium.
  - Pure helpers in `src/lib/client.ts` and `forms.ts`, with vitest tests.
- **Web-admin:** Settings → Customer app (`/settings/customer-app`): the code and its QR code, create or replace the code, linked customers with their shared aquariums, end a link.
- **Configuration:** `PUSH_PROVIDER` and `EXPO_ACCESS_TOKEN` in `.env.example`. The app reads `EXPO_PUBLIC_API_URL`.

Checked:

- `pnpm test`: 428 of 430 pass (bridge 5, ai-sdk 11, contracts 20, security 4, mobile-customer 7, database 33, API 330 of 332, worker 18). The two failures are the known clock-skew tests (`pos-offline` e-journal and `care` "counts deaths since the start…"). They also fail when run alone, with the Docker clock 1.2 s behind Windows. The worker suite was run on its own because the recursive run stops at the API package.
- New tests:
  - `packages/contracts/test/customer-app.test.ts` (8): reminder times across daylight-saving changes and in Tokyo, request rules, link codes.
  - `packages/database/test/rls.test.ts` "customer-owned aquariums": owner only; nobody files rows under another person's aquarium; a shop reads only through an active share and never writes; platform support with a live grant sees nothing; ending a link revokes the share.
  - `apps/api/test/customer-app.test.ts` (12).
  - `apps/worker/test/reminders.test.ts` (6).
  - `apps/mobile-customer/test/lib.test.ts` (7).
- `pnpm typecheck` (mobile included), `pnpm depcheck` (no violations, with the new `customer-app-stands-apart` and `nothing-depends-on-customer-app` rules), `pnpm --filter @abos/web-admin build` and `pnpm --filter @abos/mobile-customer bundle:check` (Android bundle exported) pass. `expo install --check` is clean. `docs/api/openapi.json` regenerated.
- The app was not run on a phone or emulator, and the web page was not driven in a browser.

Known limits:

- Push has not been sent for real: it needs an EAS project id in `app.json` (`extra.eas.projectId`), a development or store build, and `PUSH_PROVIDER=expo` on the worker.
- The app has no two-step sign-in (MFA accounts are sent to the web), no password reset screen (use the web), no date or time pickers (typed YYYY-MM-DD and HH:MM), no offline capture and no tab icons.
- No account deletion or data export yet.
- The shop's web view of a shared aquarium, the CRM link with consent, purchase history, loyalty and AI in the app are 10b.
- Reminders fire within the worker's interval. A reminder missed while the worker was down fires once and moves to the next time.
- The dev database got the 0036 changes made during the session by hand (`psql`). A fresh `pnpm db:reset --yes` applies the final file.
- The Docker clock skew makes two older tests fail; restarting Docker Desktop resyncs the VM clock.

## Milestone 10b: customer AI and history (2026-12-06)

Built (ADR-037; migrations 0037 tables and 0038 security):

- **Contracts:**
  - `customer-shop.ts` (new): customer AI settings (`CUSTOMER_AI_DEFAULT_CAP` 50, `CUSTOMER_AI_MAX_CAP`, `CUSTOMER_AI_FEATURES`), CRM links, member codes (`memberCode`, `formatMemberCode`, `isMemberCode`), member card, purchases and receipts, loyalty, AI access per shop, customer identification, care threads and aquarium compatibility, and the shop-side views.
  - `compatibility.ts`: `compatibilityFacts` and `usedCitations`, shared by the shop's and the customer's checks.
  - `identification.ts`: `finalizeIdentification` takes an `audience`; customers get a health notice that points to their shop or a veterinarian instead of a health observation.
  - Notification kind `crm_link`; assistant source link type `aquarium`; errors `customer_ai_off`, `customer_ai_cap_reached`, `crm_link_exists`, `crm_link_not_open`.
- **Database:**
  - Tables: `customer_crm_links` (shop side, RLS for the customer and members with `customer_aquariums.read` or `customer_app.manage`; no direct writes), and owner-only `customer_ai_photos`, `customer_identifications`, `customer_ai_conversations`, `customer_ai_messages`. `customer_app_settings` gains `ai_enabled` (default off) and `ai_monthly_cap_credits` (default 50); `ai_requests` gains `channel`.
  - Functions: `app_crm_link_propose`, `app_crm_link_decide`, `app_crm_link_end`, `app_crm_link_new_member_code`, `app_crm_record_label`, `app_customer_by_member_code`, `app_my_crm_customer`, `app_my_purchases`, `app_my_purchase`, `app_my_loyalty`, `app_customer_ai_access`, `app_customer_ai_record`, `app_customer_ai_month`. `app_guard_shop_link` now also closes CRM links; `app_ai_photos_claim` and `app_ai_conversations_purge` also cover customers' photos and threads.
  - Triggers: customer photos only under `users/<owner>/ai-photos/` and never moved to another result; deleting an identification expires its photos; thread expiry as for shop threads.
- **API** (`apps/api/src/customer-app/`; every route is in the OpenAPI document):
  - `ai-runner.ts`: `CustomerAiRunner` (platform switches and gateway, the shop's access and cap, call outside the transaction, request logged on the shop with `channel = customer_app`).
  - `identify.ts`: `/me/identification-photos`, `/me/identifications` (create, list, read, delete).
  - `care.ts`: `/me/care/threads` (start, follow up, list, read, delete); published knowledge by words only plus the customer's aquarium records.
  - `compatibility.ts`: `/me/aquariums/:id/compatibility` (free rules) and `/explain` (worded, on a shop's credits).
  - `history.ts`: `/me/crm-links/:id/decision`, `DELETE /me/crm-links/:id`, `/me/shops/:linkId/member-card` (read, replace), `purchases`, `purchases/:saleId`, `loyalty`.
  - Shop side: `PATCH /customer-app/settings` (AI switch and cap), `POST /customer-app/customers/:linkId/crm-link`, `DELETE /customer-app/crm-links/:id`; the customer list carries the CRM link; the settings view carries AI use this month.
  - The till's customer search (`crm/customers.ts`) recognises a member code.
  - `livestock/compatibility.ts` exports `wordExplanation` and `explanationView`; `livestock/identification.ts` has a customer prompt (`identify-customer-v1`).
- **Web-admin:** Settings → Customer app: customer AI switch, cap and use this month; CRM link per linked customer (propose with a record picker, withdraw, unlink); shared aquarium names open the new read-only page `/settings/customer-app/aquariums/[id]` (no background refetch, so the customer's access log is not padded). The till's customer box attaches a customer on a member-card scan.
- **Customer app:** shop detail (approve or decline a record request, unlink), purchases and receipts, points, member card QR with replace; AI hub with a shop picker and plain reasons when AI is unavailable; identification (up to 4 photos, history, delete); care assistant threads with cited sources; compatibility check for an aquarium with "Explain in plain words". New dependencies `expo-image-picker`, `react-native-svg`, `react-native-qrcode-svg`. Helpers in `src/lib/shop.ts` and `ai.ts`.
- **Module rule:** `customer-app-stands-apart` now allows `ai/runner`, `knowledge/documents`, `livestock/identification` and `livestock/compatibility`.

Checked:

- `pnpm test` parts: 459 of 461 pass (bridge 5, ai-sdk 11, contracts 26, security 4, mobile-customer 19, database 35, API 339 of 341, worker 20). The two failures are the known clock-skew tests (`pos-offline` e-journal and `care` "counts deaths since the start…").
- New tests:
  - `apps/api/test/customer-shop.test.ts` (9): CRM link propose, decide, end; history and loyalty only while linked; member code at the till; AI off by default, cap reached, request billed to the shop; identification, care and compatibility with a fake gateway.
  - `packages/database/test/rls.test.ts` "customer records and customer AI (ADR-037)" (2): no direct writes, only the proposed customer decides, no reads of the shop's tables, member code inside the shop only, AI rows owner-only, billing only through one's own link.
  - `apps/worker/test/photos.test.ts` and `conversations.test.ts`: customer photos and threads purged.
  - `packages/contracts/test/customer-shop.test.ts` (5) and `apps/mobile-customer/test/shop.test.ts`.
- `pnpm typecheck`, `pnpm depcheck` (no violations), `pnpm --filter @abos/web-admin build`, `pnpm --filter @abos/mobile-customer bundle:check` and Prettier pass. `docs/api/openapi.json` regenerated.
- Not run on a phone or emulator, and the web pages were not driven in a browser.

Known limits:

- Customers get no health assistant; the care assistant uses words-only search of published knowledge, without the shop's documents or embeddings.
- Only reminders are pushed to phones; CRM link notices stay in the in-app inbox.
- The app reads one shop from `GET /me/shops` (no single-shop endpoint).
- The record picker in web-admin finds active records only.
- Purchase history shows only sales on the linked record.
- The dev database got 0038's `app_my_loyalty` and `app_crm_record_label` by hand (`psql`) during the session; a fresh `pnpm db:reset --yes` applies the final file.
- The Docker clock skew still makes two older tests fail.

## Milestone 12b: IoT control (2026-12-06)

Built (ADR-042; D-12; migrations 0047 tables and 0048 security; permission `iot.command.send`, granted to admin, branch manager, livestock specialist and technician; error codes `output_overridden` (409), `safety_limit` (422), `device_offline` (409)):

- **Contracts** (`iot-control.ts`):
  - Output kinds light, feeder, pump with `HARD_LIMITS` and safe defaults.
  - Output, command, acknowledgment, schedule, config, tank automation and firmware schemas; `COMMAND_ACK_SECONDS` (30); `firmwareStatus`.
  - `deviceStatusMessage` gained `outputs` (on, brightness, override per key; at most 16) and `configVersion`. `DEVICE_TOPIC` also matches `commands/ack`. The device view gained `outputs`, `firmware`, and the `commandsTopic` and `ackTopic` connection details.
- **Database:**
  - Tables `device_outputs`, `device_commands`, `device_configs` (insert-only), `automation_rules`, `firmware_approvals`, `device_firmware` (insert-only), all with tenant RLS. `devices` gained `config_applied_version` and `config_applied_at`.
  - Guards: output kind and limits; command status moves only forward, with fixed fields and no deletes.
  - Functions:
    - `app_device_command_insert` (internal; every limit), and `app_device_command` and `app_device_config_save` (people);
    - `app_device_commands_claim` and `app_device_commands_take` (delivery), `app_device_command_ack`, `app_device_commands_expire`, `app_device_command_failed`;
    - `app_leak_automation`, plus helpers for feeder portions, the device's time zone, and alert recipients.
    - `app_device_alert_opened` now runs the leak rule first, and its event carries `pumpsOff`. `app_device_report_status` stores outputs, config version and firmware history.
- **API** (`apps/api/src/iot/control.ts`):
  - Outputs: add, edit, remove.
  - Commands: send (idempotency key), list, get.
  - `GET/PUT /devices/:id/config`, `GET/PUT /tanks/:id/automation`, `GET/PUT/DELETE /iot/firmware`.
  - Device routes (Basic auth): `POST /devices/:id/status`, `GET /devices/:id/commands/pending`, `POST /devices/:id/commands/:commandId/ack`.
- **Device gateway:**
  - EMQX authz lets a device subscribe to its own `…/commands` and publish its own `…/commands/ack`.
  - The shared subscription also reads acknowledgments.
  - `publishPending` is woken by `LISTEN device_commands`, with a 2-second poll as a safety net; expiry runs every 10 s.
  - The simulator answers commands over MQTT or HTTP (`--output`, `--override`, `--reject`, `--silent`) and reports outputs in its status.
  - `DatabaseHandle` gained `listen`.
- **Worker:**
  - `iotLoop` also expires commands.
  - New email when an automatic switch-off fails (`device_command.failed`). The leak email says how many pumps were switched off.
- **Web-admin:**
  - Device page:
    - Equipment: controls per output with the last command followed to its answer, a manual-switch badge, pump switches confirmed, and add, edit or remove outputs.
    - Schedule: editor; the latest version against the version the device runs.
    - Commands: a log. Firmware status sits in the device facts.
  - Settings › Approved firmware.
  - The tank's Sensors card has the leak rule switch.

Decisions taken in the milestone (defaults; the owner may change them):

- Limits are per output, inside hard limits. Defaults: light 100 %; feeder 2 portions per feeding and 4 a day; pump 120 s between switches.
- A person's command expires after 2 minutes unsent, an automatic one after 10 minutes, and a schedule after 24 hours. A sent command fails after 30 s with no answer.
- A newer command for an output replaces one not yet sent; only the newest schedule is delivered.
- The pump interval holds back people only; an automatic switch-off is never delayed. Automation never switches anything on.
- The leak rule is off for every tank until a person with `iot.manage` turns it on. It switches every active pump on the tank's live devices.
- Only a failed automatic command sends an email; a person sees their own command's result on screen.
- Firmware versions are compared exactly (after trimming).

Checked:

- `pnpm test`: all 645 pass (bridge 5, ai-sdk 11, contracts 60, payments 6, security 4, mobile-customer 39, mobile-staff 18, web-storefront 5, database 35, API 418, device gateway 10, worker 34).
- New tests:
  - `apps/api/test/iot-control.test.ts` (13): outputs and limits, permission and idempotency, safety limits, supersede, HTTP delivery and acknowledgment, late answers, expiry, override, pump interval, feeder day with schedule, disabled device, schedules and applied version, the leak rule and its failure event, automation never switching on, firmware, isolation, plan feature.
  - `packages/contracts/test/iot-control.test.ts` (6).
  - `apps/device-gateway/test/gateway.test.ts` (+3: publishing, acknowledgment topic, expiry; authz checks for the new topics).
  - `apps/worker/test/iot.test.ts` (+1, and the email checks).
- End to end on the dev stack, with EMQX and the rebuilt gateway, on the "M8b Web Check" tenant's "E2E probe" (a light output `light-1` was added):
  - With no device connected, a light command was published and failed `no_ack` after 30 s.
  - With the simulator connected over MQTT, the next command was published at once (NOTIFY), acknowledged, and the output's state recorded as on at 60 %.
- `pnpm typecheck`, `pnpm depcheck` (no violations), `next build` for web-admin and Prettier pass; `docs/api/openapi.json` was regenerated.
- The web pages were not driven in a browser, and no physical device was connected.

Known limits:

- Heaters, CO2, dosing and other outputs cannot be controlled.
- A feeder's daily count knows only portions ABOS sent, not feedings a person gives by hand.
- Firmware is tracked, not installed.
- The command and schedule screens poll; there is no live push to the browser.
- The failure email is in English only and is not pushed to phones.
- The development broker still has no TLS.

## Milestone 12a: IoT sensing (2026-12-06)

Built (ADR-041; migrations 0045 tables and 0046 security; plan feature `iot` and limit `devices` in Business (25) and Enterprise (unlimited); permissions `iot.read`, `iot.manage`, `iot.calibrate`, `iot.alerts.manage`, granted by the system role templates: admin all, branch manager and livestock specialist read/calibrate/alerts, technician read/calibrate, breeder read):

- **Contracts** (`iot.ts`):
  - `METRICS`: the eleven water parameters on the water-test scale, plus water level (%), flow (L/min), pump power (W) and leak (0/1), with their accepted units.
  - `normalizeTelemetry`: unit conversion and refusals (unknown metric or unit, out of physical range, clock more than 120 s ahead, older than 72 h, duplicate). Message schemas `telemetryMessage` (`values` or `readings`, at most 50) and `deviceStatusMessage`, `DEVICE_TOPIC`.
  - Device, credential, calibration, sensor limit, settings, telemetry series (`seriesResolution`: raw up to 2 days, hourly up to 92, daily beyond), tank sensors and alert schemas.
  - New error codes `device_unauthorized` (401) and `device_not_assigned` (409).
- **Database:**
  - Tables `iot_settings`, `devices`, `device_credentials`, `device_assignments`, `device_calibrations` (insert-only), `tank_sensor_limits`, `device_telemetry_hourly`, `device_telemetry_daily` and `device_alerts`, all with tenant RLS. `device_telemetry` is partitioned by month, defined in custom SQL only, with RLS on each partition.
  - Functions (definer; those for devices and the worker refuse user contexts through `app_require_system`): `app_device_authenticate`, `app_device_access`, `app_device_ingest`, `app_device_report_status`, `app_tank_water_range`, `app_device_live`, `app_device_alert_opened`, `app_iot_freshness`, `app_telemetry_partitions`, `app_telemetry_retention`. `app_usage` counts devices; the `devices_limit` trigger enforces the plan.
  - Guards: a retired device is final; a credential is only revoked; assignments only end; alert status moves only forward.
  - The application role cannot read `device_credentials.secret_hash`.
- **API** (`apps/api/src/iot/`):
  - `/devices`: list, register, get, edit and retire, status, issue and revoke credentials, `PUT /devices/:id/tank`, calibrations, telemetry series.
  - `/device-alerts`: list, get, acknowledge, resolve with a note. `GET /tanks/:id/sensors`, `PUT /tanks/:id/sensor-limits`, `GET/PUT /iot/settings`.
  - Public `POST /devices/:id/telemetry` with Basic authentication, rate-limited.
  - Config `MQTT_PUBLIC_URL` (shown to staff as the broker address).
- **Device gateway** (`apps/device-gateway`, new):
  - The EMQX HTTP hooks `/mqtt/auth` and `/mqtt/authz` on port 57710, guarded by `x-hook-secret`.
  - An MQTT v5 shared-subscription client that stores telemetry and status. It keeps retrying when the broker refuses its login, for example while EMQX cannot yet reach the hooks.
  - `simulate.ts`: development readings over MQTT or HTTP with a real credential.
- **Worker:**
  - `iotLoop`: freshness every minute (`IOT_FRESHNESS_INTERVAL_MS`), partitions and retention every hour (`TELEMETRY_RAW_DAYS` 90, `TELEMETRY_HOURLY_DAYS` 730).
  - Alert emails for out of range, leak and no data, linking to `/devices/alerts/<id>`.
- **Infrastructure:**
  - EMQX 5.8.6 in the dev compose file (MQTT 127.0.0.1:57883, dashboard 57818). `infrastructure/docker/emqx/base.hocon` points authn and authz at the gateway on the host; the hook secret there must equal `MQTT_HOOK_SECRET`.
  - New `.env` settings: `MQTT_*` and `TELEMETRY_*`. Root script `pnpm dev:gateway`.
- **Web-admin:**
  - Devices (list, register).
  - Device page:
    - connection and last reading, latest readings judged against the tank's range with a "not verified" mark;
    - a readings chart: the average line with a min–max wash, the tank's range as a band, crosshair tooltip, arrow keys, a table view;
    - placement with history, connection details with copy buttons, the secret shown once, issue and revoke, calibration form and history.
  - Alerts (list, detail, acknowledge, resolve).
  - Settings (alert confirmation).
  - A **Sensors** card on each tank page with equipment limits.
  - The nav entry now opens `/devices`.
- **Boundaries:** dependency-cruiser rules `iot-stands-apart`, `nothing-depends-on-iot`, `device-gateway-stays-thin`.

Decisions taken in the milestone (defaults; the owner may change them):

- Confirmation defaults: 3 consecutive readings, a second sensor within 15 minutes, a water test within 120 minutes (per tenant). Leaks use the same rule.
- Only readings under an hour old that are the sensor's newest can open or confirm an alert; late buffered readings are stored and charted.
- An alert is cleared automatically when the condition ends, but resolved only by a person with a note.
- Water level, flow and pump power use per-tank equipment limits; without a range nothing is judged.
- Raw readings are kept 90 days, hourly rollups 2 years, daily rollups indefinitely.
- Alert emails go to owners and members with `iot.alerts.manage` who can see the branch.
- A trial plan may have no devices: the rule that the trial plan allows at least one of every limit now skips `devices`.

Checked:

- `pnpm test`: all 622 pass (bridge 5, ai-sdk 11, contracts 54, payments 6, security 4, mobile-customer 39, mobile-staff 18, web-storefront 5, database 35, API 405, device gateway 7, worker 33).
- Found by the full run: two control-plane tests needed the new `devices` limit and `iot.read` in support's read list. The trial-plan rule refused a plan with 0 devices; it now skips `devices`.
- New tests:
  - `apps/api/test/iot.test.ts` (20): registration and credentials, HTTP ingest, calibration, placement history, confirmation by each path, freshness, clearing, alerts, limits, plan limit and isolation, and the SQL range matching the tank water view.
  - `apps/device-gateway/test/gateway.test.ts` (7), `apps/worker/test/iot.test.ts` (3), `packages/contracts/test/iot.test.ts` (6).
  - `packages/database/test/entitlements.test.ts` now expects `iot.read` among support's read permissions.
- End to end on the dev stack, with EMQX and the gateway running, on the "M8b Web Check" test tenant (a test tank E2E-1 and device "E2E probe" were added there):
  - the simulator's readings over MQTT and a reading over HTTP were stored and placed on the tank;
  - a wrong secret was refused by the broker and by HTTP (401);
  - a publish to another device's topic was denied.
- Found and fixed: the gateway stopped for good when EMQX refused its first login while the hooks were still starting; it now retries.
- `pnpm typecheck`, `pnpm depcheck` (no violations), `next build` for web-admin and Prettier pass; `docs/api/openapi.json` was regenerated.
- The web pages were not driven in a browser, and no physical device was connected.

Known limits:

- No TLS on the development broker; production needs TLS listeners and `MQTT_PUBLIC_URL`.
- Device secrets only: client certificates and customer-owned devices come later.
- No commands, automation, overrides or firmware management (built in 12b).
- The chart shows one device and one metric at a time; there is no tank-wide or multi-device comparison.
- The alert emails are in English only. Push notifications are not sent for device alerts.

## Milestone 11c: wholesale and app ordering (2026-12-06)

Built (ADR-040; migrations 0043 tables and 0044 security; permission `wholesale_buyers.manage` in the admin template; plan features `wholesale` and `ecommerce`):

- **Contracts** (`commerce.ts`):
  - Rules: `wholesaleUnitPrice` (the highest tier the quantity reaches, else the branch price), `creditAvailable` (limit less owed less held by open account orders), `confirmableQuantities` (at most what was ordered, whole heads, at least one item).
  - Order status `submitted` (first; open; staff may cancel it), payment mode `account` (only with `wholesale`), order channel `web` or `app`, `orderedQuantity` on order lines, `wholesale` and `customer` on order summaries, `onAccount` on till orders.
  - Wholesale buyers (statuses, `BUYER_INVITE_DAYS` = 14, invite, invitation), `storeViewer`, `myStore`, `confirmOrderRequest`; catalog `wholesaleFrom` and variant `tiers`.
  - `RESERVED_SLUGS` (`common.ts`): storefront paths cannot be business slugs.
  - New error codes: `invitation_invalid` (410), `wholesale_unavailable` (403), `buyer_exists` (409).
- **Database:**
  - New table `wholesale_buyers` with tenant RLS (read with `wholesale_buyers.manage` or `customers.read`) and the guard trigger `app_guard_wholesale_buyer` (staff may only re-send or remove).
  - `orders`: `channel`, `wholesale_buyer_id`, `confirmed_at`, `confirmed_by`, status `submitted`, payment mode `account`; `order_items.ordered_quantity`; `user_notifications.pushed_at`.
  - Functions: `app_wholesale_buyer_of`, `app_wholesale_price`, `app_order_credit_available`, `app_order_confirm`, `app_buyer_invitation`, `app_buyer_invitation_decide`, `app_store_viewer`, `app_my_stores`, `app_notifications_push_claim` (worker only). Replaced for wholesale: `app_store_catalog`, `app_store_item` (new `p_wholesale` argument), `app_store_check`, `app_order_checkout`, `app_order_changed`, `app_guard_order`, `app_my_order(s)`, `app_my_order_cancel`, `app_orders_due`, `app_order_expire`, `app_order_handover` (account orders need account payments equal to the total), `app_order_reopen`, `app_order_reserved` (submitted holds stock).
- **API:**
  - `apps/api/src/commerce/wholesale.ts`: `/wholesale-buyers` (list, invite, resend, revoke) and the public `/buyer-invitations/:token` (show, accept, decline; rate-limited).
  - `StoreScope.viewer`: public store routes read a signed-in viewer when a token is sent. `GET /store/:slug/viewer`; `wholesale=true` on catalog and item; quotes and orders take `wholesale`, payment mode `account` and `channel`.
  - `POST /orders/:id/confirm` (idempotent); orders list filter `wholesale`; `GET /me/stores`.
  - Till: an order on account must be charged as one `account` payment equal to its total (`order_mismatch` otherwise).
  - App payments: checkouts for `channel: 'app'` return to the storefront's `/app-return/:orderId`.
- **Worker:** the invitation email (token re-derived, never in the outbox); order emails for sent, confirmed (to pay, or on account) and ready on account; `pushLoop` every 15 s (`PUSH_INTERVAL_MS`) pushes non-reminder notifications through Expo when `PUSH_PROVIDER=expo`.
- **Web-admin:** customer page tab **Online buyers** (invite, send again, remove); orders list **Buyer** filter (retail or wholesale), wholesale badge and business name; order page **Confirm the order** card (quantities, note), "ordered N" on lowered lines; the till loads an order on account with its customer and a locked account payment.
- **Storefront:** `/invite/[token]` (sign in or up with the invited email, accept or decline); a bar to order for the business or as oneself; trade prices in the catalog and item pages (tier table); cart with "Charge to the account" and the credit left, "Send the order"; orders show waiting for the shop, ordered quantities and the business; `/app-return/[orderId]` hands back to the app.
- **Customer app:** Shops tab shows **Order online** for linked shops with a store and **My online orders**; screens `store/[slug]` (catalog, branch, search, trade toggle), `store/[slug]/[kind]/[id]` (item, tiers, add to cart), `store/[slug]/cart` (quote, fulfilment, address, payment, place with `channel: 'app'`), `shop-orders`, `shop-order/[id]` (tracking, pay through `expo-web-browser` auth session, check payment, cancel). Order notifications open the order. New dependency `expo-web-browser` ~58.1.0; the API client sends `Idempotency-Key`.

Decisions taken in the milestone (defaults; the owner may change them):

- A wholesale order holds stock for the pickup hold time while it waits for confirmation; the worker expires it after that.
- Confirming keeps the unit price that was quoted, even when a lower quantity falls below a tier.
- Credit is checked when the order is placed and again at confirmation; the limit counts open account orders.
- Only items published online can be ordered wholesale; livestock sells at its listing price (no price list for livestock).
- A buyer is tied to one business per shop at a time; removing them ends access but leaves past orders.
- The app's carts live in memory while the app runs.
- Push now covers every in-app notification except reminders (which push on their own).

Checked:

- `pnpm test`: all 586 pass (bridge 5, ai-sdk 11, contracts 48, payments 6, security 4, mobile-customer 39, mobile-staff 18, web-storefront 5, database 35, API 385, worker 30). The two clock-skew tests passed this run.
- New tests: `apps/api/test/wholesale.test.ts` (15): invitations (permission, one open per email, token, wrong email, used once), viewer, wholesale catalog and tiers, quotes on account, submitted order holding stock, staff filter, no handover before confirmation, confirmation lowering a quantity, credit refusal, till handover on account with the customer balance, buyer and staff cancel, online payment after confirmation, `/me/stores`, the app return URL, removal. `packages/contracts/test/commerce.test.ts` (+4), `apps/worker/test/reminders.test.ts` (+1 push claim), `apps/worker/test/orders.test.ts` (+2 emails), `apps/mobile-customer/test/store.test.ts` (10).
- Found and fixed while testing: `GET /store/:slug/items/...` answered 400 without `?wholesale` (ZodPipe turns a missing value into `{}`); it now takes one query schema.
- `pnpm typecheck`, `pnpm depcheck` (no violations), `next build` for web-admin and the storefront, the customer app's Expo bundle check and Prettier pass; `docs/api/openapi.json` was regenerated.
- Nothing was run on a phone or emulator, no real PayMongo account was used, and the web pages were not driven in a browser.

Known limits:

- The deep link back from PayMongo needs a development or store build; Expo Go may not open `abos-customer://`. The app then shows the order when the browser is closed, and "I have paid" checks it.
- The app's cart is lost when the app closes.
- A buyer sees trade prices only for items with a price-list entry; there is no per-business catalog.
- Staff cannot add items or raise quantities when confirming; the buyer places another order.
- Walk-in till sales still do not see what open orders hold.
- The invitation and order emails are in English only.

## Milestone 11b: commerce (2026-12-06)

Built (ADR-039; migrations 0041 tables and 0042 security; plan feature `ecommerce` in Business and Enterprise; permissions `storefront.manage`, `orders.read`, `orders.manage`; platform support can read orders):

- **Contracts** (`commerce.ts`):
  - Rules: `zoneCovers` (postal codes and ranges), `deliveryFee` (free-over amount), `orderLineTotal`, `canMoveOrder` (staff moves).
  - Statuses: fulfilments (pickup, delivery, courier), payment modes (online, at pickup), order and payment statuses, PayMongo methods.
  - Requests: storefront settings, gateway keys (PayMongo-shaped only), branches, zones (courier zones never allow live animals), items, cart lines (whole heads for livestock), quote, order, staff moves, tracking, cancel, refund.
  - POS: the `online` tender; `orderItemId` on sale lines (one source per line). Finance: system account `online_receivables` (1105 "Online payments receivable"). New error code `order_mismatch`.
- **Payments** (`packages/payments`, new): the `PaymentGateway` interface and the PayMongo client (Checkout Sessions, expire, refunds, webhooks, key check), webhook signature check (HMAC-SHA256 over `t.rawBody`), AES-GCM key sealing; 6 tests.
- **Database:**
  - New tables: `storefront_settings`, `storefront_branches`, `storefront_items`, `delivery_zones`, `orders`, `order_items`, `order_payments`, `order_events`; tenant RLS and `(tenant_id, id)` keys.
  - `sale_lines.order_item_id`; deferred trigger `sale_payments_online_check` (the online tender equals what the order paid).
  - Definer functions: public catalog (`app_store_info`, `app_store_catalog`, `app_store_item`, `app_store_check`), buyer (`app_order_checkout`, `app_my_orders`, `app_my_order`, `app_my_order_cancel`, `app_order_payment_open`), payments (`app_order_payment_result`, `app_store_gateway`), worker (`app_orders_due`, `app_order_expire`), till (`app_order_handover`; a void reopens the order through `app_order_reopen`), stock (`app_order_reserved`, `app_listing_saleable`).
  - Account 1105 is seeded for every tenant (`app_seed_commerce_accounts`, also on new tenants).
- **API** (`apps/api/src/commerce/`; every route is in the OpenAPI document):
  - Staff: `/storefront/settings`, `/storefront/gateway` (connect checks the key and registers the webhook; the secret is never returned), `/storefront/branches`, `/storefront/zones`, `/storefront/items`; `/orders` (list, detail, status moves, tracking notes, cancel with PayMongo refund, refund of a late payment).
  - Public and buyer: `/store/:slug` (info, catalog, item, quote, place order), `/me/orders` (list, detail, pay, refresh, cancel).
  - `POST /webhooks/paymongo/:tenantId`: signature checked with the shop's secret, then the checkout is read again with the shop's key.
  - Till: `GET /pos/orders?terminalId`; `pos/sales.ts` checks order lines against the order (`order_mismatch`), prices them at the order's unit price, requires the online tender to equal what was paid, and hands over the order in the same transaction. Offline tills refuse the online tender.
  - Module rules (dependency-cruiser): commerce imports no business module; only the POS imports commerce, and only `commerce/till.ts`.
- **Worker:** order loop every minute (`expireOrdersOnce`): checks an unpaid order's checkouts with PayMongo before expiring it (a paid one places the order), expires checkouts, and expires uncollected pickup orders. Buyer emails for received, ready (pickup), dispatched, cancelled (with the refund) and expired orders, linking to the storefront.
- **Web-admin:** Settings → Online store (store, PayMongo, branches, delivery zones, published items); `/orders` list with filters and detail (moves, cancel, refund, tracking notes); the till's **Online order** button loads an order, locked, with its customer and online tender.
- **Storefront** (`apps/web-storefront`, new; Next.js on port 3220, `pnpm dev:storefront`): sign-in and sign-up, the shop's catalog by branch, item pages (livestock shows saleable heads), a browser cart priced by the API, checkout with fulfilment, zone and payment mode (verified email required, client UUID), PayMongo redirect, the buyer's orders with tracking, pay now, "I have paid" and cancel.

Decisions taken in the milestone (defaults; the owner may change them):

- Checkout needs a verified email. The cart lives in the browser and is priced again by the API.
- Delivery and courier orders must be paid online; pickup orders can be paid online or at pickup.
- Orders are handed over at the till, which issues the invoice and moves the stock. One sale carries at most one order.
- Online payments land in 1105 "Online payments receivable"; PayMongo fees and payouts are left to a manual journal.
- Listings sold one named animal at a time are not sold online.

Checked:

- `pnpm test`: all 554 pass (bridge 5, ai-sdk 11, contracts 44, payments 6, security 4, mobile-customer 29, mobile-staff 18, web-storefront 5, database 35, API 370, worker 27). The two clock-skew tests passed this run.
- New tests: `apps/api/test/commerce.test.ts` (16): settings and gateway, catalog and quote, orders and webhook, stock held, staff moves, till handover and journals, cancel and refunds, expiry and late payment, livestock rules. `apps/worker/test/orders.test.ts` (5), `packages/contracts/test/commerce.test.ts` (9), `packages/payments` (6), `apps/web-storefront/test/cart.test.ts` (5).
- Found and fixed while testing: the new account first took code 1110, which is "Accounts receivable" in the seeded chart, so new tenants lost their receivables account. It is 1105 now, and the chart test counts 71 accounts.
- `pnpm typecheck`, `pnpm depcheck`, `next build` for web-admin and the storefront pass; `docs/api/openapi.json` was regenerated.
- No real PayMongo account was used, and the storefront and web-admin pages were not driven in a browser.

Known limits:

- The PayMongo client follows PayMongo's documentation (checkout expire endpoint, `Paymongo-Signature` format) but has not been tried against a live or test account.
- Walk-in till sales do not see what open orders hold.
- No partial refunds before handover; after handover, returns go through the till with its recorded methods, and the online part is refunded through PayMongo by hand.
- Gateway fees and payouts are not journalled automatically.
- The cart is per browser; there is no saved cart across devices.
- Individually tracked listings are not sold online.
- The email verification link in the sign-up email points at web-admin, not the storefront.
- Order emails and the storefront are in English only; there is no SMS.

## Milestone 11a: aquarium services (2026-12-06)

Built (ADR-038; migrations 0039 tables and 0040 security; plan feature `services` in Professional and up; permissions `services.read`, `services.manage`, `services.perform`):

- **Contracts** (`services.ts`):
  - Money: `serviceLineAmount`, `serviceTotal` (thousandths of a unit, half up, minor units).
  - Quotations: `effectiveQuotationStatus` (a sent quotation past its date reads as expired).
  - Contracts: `contractVisitDates`.
  - Requests for every route. PATCH schemas use `withoutDefaults`, because zod 4 applies defaults inside `.partial()`.
  - `workRecord`: the offline technician record.
  - `saleLineInput`: a till line names exactly one of a product, livestock or a service bill line.
  - New error codes: `bill_mismatch` and `quotation_expired`.
- **Database:**
  - New tables: service aquariums; requests; quotations and their lines; jobs with technicians; work records; readings; materials; photos; sync issues; reports; bills and their lines; contracts and their lines.
  - Every new table has tenant RLS and a `(tenant_id, id)` key.
  - Sale lines gain `service_bill_line_id`.
  - Functions:
    - `app_service_bill_charge`: checks every line and the customer, and marks the bill charged.
    - `app_service_contracts_run`: run by the worker; it refuses user contexts.
    - `app_service_today`.
    - `app_my_services`, `app_my_service_request`, `app_my_quotation_decide` and `app_my_service_report`, for customers on an active CRM link.
  - Stock movement type `service_use` with source `service_job`.
  - Journal: `postServiceMaterial` posts the cost of used materials.
- **API** (`apps/api/src/services/`; every route is in the OpenAPI document):
  - Routes:
    - `service-aquariums`;
    - `service-requests` (close);
    - `service-quotations` (draft, send, withdraw, decision);
    - `service-jobs` (schedule from an approved quotation or for a customer, change, cancel, photos idempotent by client UUID);
    - `technician/jobs` (the offline pack: jobs, profile ranges, last readings, van stock with barcodes) and `technician/sync`;
    - `service-sync-issues` (resolve);
    - `service-reports/:id` (by report or job id);
    - `service-bills` (list, lines, cancel);
    - `service-contracts`.
  - Sync applies each record once per client UUID, each in its own transaction:
    - outcomes are duplicate, applied, conflict (`job_changed` issue) or rejected with an error;
    - a material the stock location can't cover stays `shortfall` with a `stock_shortfall` issue. It is posted inside a nested `tx.transaction`, because postgres-js fails the whole transaction at commit for a failed statement outside a driver savepoint.
  - Completing a job writes the report snapshot and a bill waiting at the till. The bill holds the quotation lines (or the contract's per-visit lines) plus billable materials at shelf price.
  - Customer routes are in `customer-app/services.ts`: `/me/shops/:linkId/services`, `/me/shops/:linkId/service-requests`, `/me/service-quotations/:id/decision` and `/me/service-reports/:id`.
- **Till:**
  - Sale lines with `serviceBillLineId` are priced from the bill, move no stock, and are charged whole through `services/bills.ts`.
  - A void reopens the bill. A return never restocks a bill line.
  - Module rule: the POS imports only `services/bills.ts`, and services never import the till, livestock, health, breeding, AI or tanks.
- **Worker:** contract loop (`runServiceContractsOnce`): visits 14 days ahead and monthly fee bills, each once.
- **Web-admin:**
  - `/services` has tabs for jobs, requests, quotations, sync issues, contracts, aquariums and bills, gated by the plan feature and the services permissions; a cashier with only `pos.sell` sees bills.
  - Printable report: `/services/report/[id]`.
  - The till has a **Service bill** button (online only, needs the `services` and `crm` modules). It loads a bill's lines, locked, and the bill's customer. A bill is removed whole, and a bill in the cart blocks the sale while offline.
- **Staff app** (`apps/mobile-staff`, new; Expo SDK 58, imports only `@abos/contracts`):
  - Sign-in with MFA, then choose the shop.
  - Offline start from the saved pack. Job detail with call and maps links.
  - Start and complete, with live reading checks, material search by name, SKU or barcode, and camera photos.
  - A durable outbox: photos first, then records in batches of 20, falling back to one by one. Conflicts and rejections are shown with fix, resend or drop.
  - Sign-out syncs first and warns about unsent work.
- **Customer app:** a services screen per shop (requests, quotations with approve or decline, upcoming visits, reports), a request form, and quotation and report screens.

Checked:

- `pnpm test` parts: 511 of 513 pass.
  - By package: bridge 5, ai-sdk 11, contracts 35, security 4, database 35, mobile-customer 29, mobile-staff 18, worker 22, API 352 of 354.
  - The two API failures are the known clock-skew tests (`pos-offline` e-journal and `care` "counts deaths since the start…").
- New tests:
  - `apps/api/test/services.test.ts` (13): plan gating; the full flow from quotation through app approval, job, pack, photos, sync, report and bill, to shortfall resolution and till charge and void; conflicts; rejected records; contracts.
  - `packages/contracts/test/services.test.ts` (9).
  - `apps/worker/test/services.test.ts` (2).
  - `apps/mobile-staff/test/lib.test.ts` (18).
  - `apps/mobile-customer/test/services.test.ts`.
- `pnpm typecheck`, `pnpm depcheck` (no violations), `pnpm --filter @abos/web-admin build`, both Expo bundle checks and Prettier pass. `docs/api/openapi.json` was regenerated.
- Nothing was run on a phone or emulator, and the web pages were not driven in a browser.

Known limits:

- Picking technicians in web-admin uses `GET /members` (needs `members.read`), and picking customers uses `GET /customers` (needs `customers.read`). There is no services-scoped technician list yet.
- The till finds a bill's customer by searching its code. There is no "till customer by id" endpoint.
- No endpoint lists a CRM customer's shared app aquariums, so a service aquarium's link to one is read-only in web-admin.
- The customer app has no single-quotation route; it reads the services list. Dates are typed as text, and there is no offline cache.
- Staff app:
  - It has no network listener; retries happen on app focus and every 30 seconds.
  - One test method applies to all readings in a form, and the screen doesn't offer photo captions.
  - Work for another shop is sent only when that shop is chosen again.
- Offline tills cannot charge service bills.
- Contract schedule changes apply only to visits not yet created.
- Retrying a failed photo upload in web-admin creates a new upload id, so the retry isn't de-duplicated.
- The dev database got the final `app_post_journal` by hand during the session; a fresh `pnpm db:reset --yes` applies the final file.
- Under the full parallel `pnpm test`, a suite occasionally fails while starting up, and the worker once failed after the API run; each passes when rerun. The Docker clock skew still makes two older tests fail.

## Web admin on shadcn/ui (2026-12-06)

Asked by the owner: web-admin should look like the shadcn/ui blocks (https://ui.shadcn.com/blocks). Not a milestone; no API or database change.

- Set up with the shadcn CLI 4.24 (`components.json`: Radix base, Nova preset, CSS variables). Primitives in `apps/web-admin/src/components/ui/`: alert, avatar, badge, breadcrumb, button, card, checkbox, collapsible, dropdown-menu, input, label, native-select, separator, sheet, sidebar, skeleton, table, textarea, tooltip; `src/hooks/use-mobile.ts`; `src/lib/utils.ts` (`cn`, from shadcn's `cn` package). New dependencies: `radix-ui`, `class-variance-authority`, `cn`, `tw-animate-css`, `shadcn` (for its `tailwind.css`), `geist` (the font through next/font/local, so builds need no network).
- Theme: shadcn neutral, with the ABOS teal as `--primary`, `--ring` and `--sidebar-primary`. The old token names are now aliases of the shadcn variables (`ink` = foreground, `ink-muted` = muted-foreground, `line` = border, `surface` = card, `canvas` = muted; `danger`, `success`, `warn` and their `-soft` shades have their own variables, light and dark). The `.dark` values exist but there is no dark-mode switch.
- The page kit moved from `src/components/ui.tsx` to `src/components/ui/index.tsx` with the same exports and props, now built on the primitives: `Button` variants map to default/outline/destructive/ghost; `Select` is the native select (no `size` list box); `Card` keeps visible overflow for pickers; `Tabs` is the shadcn segmented style. No page needed changing.
- App shell (`(app)/layout.tsx`, `components/app-sidebar.tsx`), after the sidebar-07 and dashboard-01 blocks: inset sidebar that collapses to icons (Ctrl/Cmd+B, the rail, a sheet on mobile), business switcher with "New business", navigation in sections (`NAV_GROUPS`: Overview, Sales, Stock, Aquatics, Finance, AI, Business), user menu (Account, Control plane, Sign out); a header with a breadcrumb (business › section) and a branch picker. The control plane uses the same sidebar; settings has a shadcn-style side nav; the sign-in pages are a card on a muted background. Printing hides the sidebar through CSS (`[data-slot=sidebar]`).
- Checked: web typecheck, production build, `pnpm depcheck`, Prettier on the changed files. Headless Chromium against the running dev stack at 1440×900 and 390×844: sign-in, dashboard, a customer form, settings/members (table, badges, checkboxes), POS, the user menu, the collapsed sidebar, mobile. It left a test account and business in the dev database (`ui-shadcn-mxbq5mnh@example.test`, slug `ui-check-mxbq5mnh`).
- Second pass (same day, asked by the owner: "graphs, stock images and your enhancement suggestions"):
  - Dashboard after dashboard-01: photo banner with greeting; "Get started" only until its steps are done; KPI cards (net sales, sales and average sale this month against the same days last month; stock value from `/inventory/valuation`); net sales per day (area chart, 7/30/90 days, gaps filled with zero); sales by category and payments by method this month (ranked bars, top five plus Other); "Needs attention" (care overview counts, active device alerts, reorder suggestions, open online orders). Every part is gated by plan feature and permission and comes from existing endpoints (`/finance/reports/sales-summary` by day and by category); no new API.
  - The sales summary report has a chart above its table (columns over time for day/month, ranked bars otherwise; hidden in print).
  - Chart colour: one series in `--chart-1`, `#0891b2` light and `#22a5c4` dark, both passing the dataviz palette validator (the brand `#0e7490` failed its chroma floor).
  - Photos (Wikimedia Commons; Unsplash refuses automated downloads): `aquascape.jpg` (CC0) on the sign-in pages, now a split layout after login-02; `planted-tank.jpg` (CC BY 2.0, The Wandering Angel, Makati; credited on the banner) on the dashboard; `freshwater-tank.jpg` (CC0) on onboarding. Re-encoded with sharp, metadata removed; licences in `public/images/CREDITS.md`.
  - ⌘K / Ctrl+K command menu (modules and settings the member can open, Account, theme) and a header "Go to…" button; theme switch (light, dark, system) in the user menu, with a dark brand scale; printing forces the light palette. The global focus outline moved into the base layer so components' own focus rings win.
  - New dependencies: `recharts` 3.8 (shadcn chart), `cmdk`, `next-themes`. New primitives: chart, command, dialog, toggle, toggle-group, input-group.
  - Checked: typecheck, build, depcheck, Prettier; headless Chromium (dashboard light and dark, command menu, report by category, dark form, sign-in) on the test business, after seeding 13 products and 14 real sales through the API (so its charts show one day of sales). Full-page screenshots restart Recharts' entry animation, so chart checks need viewport screenshots.
- Not done: pages other than the dashboard and the sales report keep their own markup inside the kit (no data-table rewrite of lists); the till sale screen, receipts and print pages were not looked at in a browser; no dark-mode switch. `apps/web-storefront` and the mobile apps are unchanged.

## Storefront redesign (2026-12-06)

Asked by the owner: a professional e-commerce look for `apps/web-storefront`, not generic, with related stock photos. Not a milestone; no API, contract or database change.

- Look: warm sand canvas, deep "abyss" teal-black bands (utility bar, footer), teal actions, coral as the one accent; Fraunces (`@fontsource-variable/fraunces`) for display headings and Geist (`geist`) for text, both from packages so builds need no network. Tokens in `src/app/globals.css`; the old names (`brand-*`, `ink`, `line`, `canvas`, `surface`, …) remain.
- Store chrome (`src/components/store/chrome.tsx`): utility bar with the branch picker and that branch's real offers; sticky header with search, account and cart; a nav of the two types and the shop's categories; trade bar; four-column footer (contact, shop links, account, branches, ways to pay).
- Catalog filters now live in the URL (`/{slug}?kind=…&category=…&q=…`, `?view=all`; `readFilters`/`catalogHref` in `src/lib/store-facts.ts`). Without a filter the store shows a home page (`components/store/home.tsx`): photo hero (tagline, about), a service strip, two type tiles, "Shop picks" (`featured=true`), categories, the first 8 items, and a "visit us" section with branches and delivery zones; with no branch online it shows a closed page with the shop's contact. With a filter it shows the catalog (`components/store/browse.tsx`) with a filter sidebar (chips on mobile), active filter chips and paging.
- Every promise on screen comes from data (`branchFacts`: pickup, delivery, courier, live-animal delivery, the lowest free-delivery threshold) or from a system rule (quarantined or on-hold stock is never sold, live animals never go by courier, prices are checked again at checkout). No invented reviews, figures or guarantees.
- Item page: breadcrumbs, gallery with thumbnails, buy box (stock at the branch, variant chips, quantity stepper, total on the button), a pickup/delivery box, species card, details and "You may also like" (same category, else same type). Cart: line rows, option cards for pickup or delivery, a sticky summary. Orders, sign-in/sign-up (split layout with a photo), invite and app-return restyled to match.
- Photos (Wikimedia Commons, all CC0 or public domain, re-encoded with sharp without metadata): `aquascape.jpg`, `live-fish.jpg`, `supplies.jpg`, `shop-tanks.jpg`, `discus.jpg` in `public/images/` with `CREDITS.md`.
- Tests: `test/store-facts.test.ts` (branch facts, URL filters, formatting). Checked: typecheck, 13 storefront tests, production build, depcheck; headless Chrome at 1440 px and a true 390 px viewport (CDP emulation, no horizontal overflow) against a throwaway sample-data server in the session scratchpad (not in the repo), and the real `pethub` store (no online branch: closed page).
- Not done: the cart has no product photos (cart items keep no image; signed URLs expire); no sorting (the catalog API has none); the shop cannot set its own hero photo or logo yet.

## Web apps audit (2026-12-06)

Asked by the owner: a full audit of `apps/web-admin` and `apps/web-storefront`, fixing any gaps. Not a milestone.

- **How:** every OpenAPI operation matched against the paths both apps call (a script; templated paths checked by hand); every internal link matched against the app routes; headless Chrome over every static web-admin route, every detail page linked from the lists (80, on a seeded business), every detail route with a nonexistent id, all at 1440 px and 390 px (console errors, failed requests, `NaN`/`undefined`/`Invalid Date` text, horizontal overflow); a scripted storefront flow (home, catalog, search, item, add to cart, sign in, place a pay-at-pickup order, my orders, unknown store/path/order/item, bad invite, app return) at both widths.
- **Coverage result:** every API operation meant for the web has a UI, except the two below (now added). Not in the web by design: `/me/*` and `/technician/*` (the mobile apps), device routes (hardware), webhooks, `/health`, `POST /pos/payment-intents` (no gateway).
- **Fixed:**
  - `GET /storefront/zones` answered 400 without `branchId`, so Settings → Online store never listed delivery zones: `ZodPipe` reads a missing value as `{}` (meant for empty bodies), and this was the one route validating a single optional query parameter. It now validates the query object; a commerce test covers both forms.
  - A rate-limited (429) or failing `/auth/refresh` signed people out of web-admin although their session was valid (the limit is 120 per 10 minutes per IP, and a shop's tills share one address). Only a refused token ends the session now; 429 and 5xx count as "offline" (stored profile, retried). The storefront no longer drops its token on 429/5xx either.
  - The `pattern` on onboarding's web address and the new product's SKU were invalid under the browsers' `v` regex flag, so they were silently ignored; escaped.
  - Warehouses can be edited (name, kind, branch) and archived or restored (`PATCH /warehouses/{id}` had no UI); branches can be edited (name, address, BIR branch code), not only archived.
  - Product page: a "Supplier prices" card per variant (`GET /supplier-products`, procurement feature and `procurement.read`): supplier, their SKU, unit cost, last received cost, minimum order, lead time, preferred.
  - Both apps: `not-found.tsx`, `error.tsx` (web-admin also `(app)/error.tsx`, storefront `[slug]/error.tsx`, so errors keep the shell) and `global-error.tsx`, in each app's style (`components/route-status.tsx`); tab icons (`src/app/icon.svg`, the fish mark). The storefront's `/favicon.ico` used to fall into `[slug]` and render a "store not open" page.
- **Checked:** typecheck (api, web-admin, storefront), commerce suite (17 tests), storefront tests (13), both production builds, depcheck, Prettier on the changed files; the crawls above end clean after the fixes. The run left a test account and business in the dev database (`audit-web-1796561720@example.test`, slug `audit-mxbuhbgq`, two products, a supplier, a customer, a tank, two pay-at-pickup orders).
- **Not changed (owner's call):** the refresh rate limit itself (120 per 10 minutes per IP) is tight for several tills behind one address; consider keying it by refresh-token family or raising it. The till sale screen and print pages were rendered, not exercised (no sale was rung up in the browser).

## Environment facts (checked 2026-12-04)

- To run: see "Commands" in [../CLAUDE.md](../CLAUDE.md). Docker Desktop must be running.
- Windows 11; Node 24.22.1, pnpm 10.33.0, Docker 29.3.1.
- Windows reserves TCP 50000–50059 and 27339 on this machine. Ports 3000, 3100, 3110, 4100, 5433, 55432, 56380, 56432, 56900, 51125 and 51126 belong to other projects. ABOS uses 57xxx for infrastructure, 4200 for the API and 3210 for web-admin.

## Session log

| Date | Session | Result |
|---|---|---|
| 2026-12-04 | Set up the repo from the owner's prompt file (Desktop "# Aquatic Petshop Operating System (ABOS.md"); Milestone 0 architecture | Docs above; commit "Milestone 0: architecture" |
| 2026-12-04 | Milestone 1 platform foundation (D-1 and D-2 confirmed with the recommended defaults) | Code above, 78 tests pass; commit "Milestone 1: platform foundation" |
| 2026-12-05 | Milestone 2 subscriptions and catalog (D-3 billing part and D-10 confirmed with the recommended defaults) | Code above, 121 tests pass; commit "Milestone 2: subscriptions, entitlements, control plane and catalog" |
| 2026-12-05 | Milestone 3 inventory and procurement (scope confirmed: core plus counts, returns, landed costs, supplier invoices) | Code above, 154 tests pass; commit "Milestone 3: inventory and procurement" |
| 2026-12-05 | Milestone 4a POS (D-3 sales part and D-4 confirmed; Milestone 4 split; hybrid receipt printing) | Code above, 177 tests pass; commit "Milestone 4a: point of sale" |
| 2026-12-05 | Milestone 4b POS offline and hardware (reconciliation queue, 72 h and 500-number blocks, Node bridge with tray, text and CSV journal); first-run setup and dev database reset, as asked by the owner | Code above, 194 tests pass; commit "Milestone 4b: POS offline and hardware; first-run setup" |
| 2026-12-05 | Milestone 5a customers, loyalty and credit (Milestone 5 split; earn and redeem; credit with limits; accrual PH chart for 5b) | Code above, 208 tests pass; commit "Milestone 5a: customers, loyalty, credit and price lists" |
| 2026-12-05 | Milestone 5b finance, the books (5b/5c split; simple expenses with receipt photo; supplier payments and aging; locked-month entries go to the first open day) | Code above, 230 tests pass; commit "Milestone 5b: finance, the books" |
| 2026-12-05 | Milestone 5c finance reports (basic/advanced by plan; direct cash flow; unassigned overheads with optional spread; comparisons, CSV and print) | Code above, 242 tests pass; commit "Milestone 5c: finance reports" |
| 2026-12-05 | Milestone 6a livestock core (D-5 both policies, default expense; D-8 curation tools, no seed; Milestone 6 split; quarantine required, waivable per group) | Code above, 262 tests pass; commit "Milestone 6a: livestock core and species knowledge" |
| 2026-12-05 | Milestone 6b livestock trade (DOA as a supplier claim; FIFO with override; offline reconciliation; returns refunded, optional requarantine) | Code above, 273 tests pass; commit "Milestone 6b: livestock trade" |
| 2026-12-05 | Milestone 7a aquatic care (Milestone 7 split 7a/7b; type profiles plus per-tank overrides; doses from stock into the cost pool; bred stock saleable by default for 7b) | Code above, 287 tests pass; commit "Milestone 7a: aquatic care" |
| 2026-12-05 | Milestone 7b breeding (broodstock status; fry as work in progress; pool of feed, direct costs and doses; partial releases) | Code above, 302 tests pass; commit "Milestone 7b: breeding" |
| 2026-12-05 | Milestone 8a AI foundation (D-7: Claude with `claude-opus-5-5` by default, Voyage embeddings; monthly AI credits per plan; Milestone 8 split 8a/8b) | Code above, 352 tests pass; commit "Milestone 8a: AI foundation" |
| 2026-12-05 | Milestone 8b AI identification (up to 4 photos, no video; 90-day photo retention, copy into batch on request; unpublished species marked; recorded plus live evaluation tiers) | Code above, 374 tests pass; commit "Milestone 8b: AI identification" |
| 2026-12-05 | Milestone 9a care and health assistants (Milestone 9 split 9a/9b; staff only in web-admin; threads deleted after 180 days; health may propose an observation, never a treatment) | Code above, 387 tests pass; commit "Milestone 9a: care and health assistants" |
| 2026-12-06 | Milestone 9b aquarium consultant and business assistant (shopping list to print, CSV and POS draft; carried species only; ai.assistants plus per-tool permissions; operating profit and cash after bills side by side) | Code above, 394 of 396 tests pass (2 timing flakes, see known limits); commit "Milestone 9b: aquarium consultant and business assistant" |
| 2026-12-06 | Milestone 10a customer ecosystem core (Milestone 10 split 10a/10b; customers in `users`; link code or QR, read-only revocable shares with an access log; customer AI later through a linked shop) | Code above, 428 of 430 tests pass (2 clock-skew flakes, see known limits); commit "Milestone 10a: customer ecosystem core" |
| 2026-12-06 | Milestone 10b customer AI and history (shop proposes CRM link, customer approves; all past sales of the record; balance, history and member QR; customer AI off until the shop enables it, 50-credit default cap, shop picked per question) | Code above, 459 of 461 tests pass (2 clock-skew flakes, see known limits); commit "Milestone 10b: customer AI and history" |
| 2026-12-06 | Milestone 11a aquarium services (Milestone 11 split 11a services / 11b commerce; `services` plan feature in Professional and up; offline Expo staff app for technicians; bills charged at the till) | Code above, 511 of 513 tests pass (2 clock-skew flakes, see known limits); commit "Milestone 11a: aquarium services" |
| 2026-12-06 | Milestone 11b commerce (D-3: PayMongo on each shop’s own account; livestock by pickup or the shop’s delivery zones, never courier; commerce split 11b/11c) | Code above, 554 tests pass; commit "Milestone 11b: commerce" |
| 2026-12-06 | Milestone 11c wholesale and app ordering (buyers invited by email; shop confirms first and may lower quantities; on account within credit, charged at the till; native shop screens in the customer app) | Code above, 586 tests pass; commit "Milestone 11c: wholesale and app ordering" |
| 2026-12-06 | Milestone 12a IoT sensing (D-6 EMQX with logins checked by the gateway; secrets now, certificates later; Milestone 12 split 12a/12b; shop tanks under an `iot` plan feature in Business and up) | Code above, 622 tests pass; end-to-end MQTT and HTTP check on the dev stack; commit "Milestone 12a: IoT sensing" |
| 2026-12-06 | Milestone 12b IoT control (D-12: lights, feeders and pumps, heaters monitored only; a confirmed leak switching pumps off is the one automatic action; schedules run on the device; firmware versions tracked, no OTA) | Code above, 645 tests pass; end-to-end MQTT command and acknowledgment on the dev stack; commit "Milestone 12b: IoT control" |
| 2026-12-06 | web-admin moved to shadcn/ui, as asked by the owner (Radix base, Nova preset; ABOS teal as primary; sidebar shell from the blocks) | See "Web admin on shadcn/ui"; typecheck, build and depcheck pass; not committed |
| 2026-12-06 | web-admin second pass: dashboard charts and KPIs from real reports, chart on the sales report, licensed aquarium photos, ⌘K menu, dark mode | Same section; typecheck, build and depcheck pass; not committed |
| 2026-12-06 | Storefront redesign, as asked by the owner (sand/teal/coral palette, Fraunces headings, home page with hero, type tiles, shop picks, categories and visit-us; filters in the URL; new item, cart and sign-in layouts; CC0 photos) | See "Storefront redesign"; typecheck, 13 storefront tests, build and depcheck pass; not committed |
| 2026-12-06 | Species listings import, as asked by the owner: a `species_listings` kind in the spreadsheet import (code, name, scientific_name, group, size_grade, price, tax_class, individual_tracking, description); a scientific name matching published species knowledge links the listing, any other stays the shop's own name and needs a group; Import button on /livestock/listings opens /settings/import?kind=species_listings; `ListingsService.createIn` shared by the route and the import | imports, livestock and platform suites pass (47 tests); typecheck, depcheck, OpenAPI regenerated; not committed |
| 2026-12-06 | Product import stock units, as asked by the owner: `parseStockUnit` in `packages/contracts/src/catalog.ts` accepts common spellings (pcs, pc, ea, each, ltr, kgs, plurals) for the standard units, and an unknown unit now lists the accepted ones | imports suite passes (8 tests); not committed |
| 2026-12-06 | Bulk publishing on the online store, as asked by the owner: `POST /storefront/items/bulk` (`bulkPublishRequest`: chosen items up to 500, or all matching a kind/search filter; only `published` changes; archived items and individually tracked listings skipped; an audit row per changed item); checkboxes, select-all and "Publish/Hide all matching" on Settings → Online store; ⌘K menu no longer crashes on autofill key events; `Table` head accepts elements | commerce, wholesale and platform suites pass (41 tests); typecheck, depcheck, OpenAPI regenerated; not committed |
| 2026-12-06 | Full audit of web-admin and the storefront, as asked by the owner (API coverage, links, headless crawl of every route at two widths, scripted storefront order) | See "Web apps audit"; zones list 400, sign-out on a rate-limited refresh, two invalid form patterns fixed; warehouse and branch editing, supplier prices on products, 404/error pages and tab icons added; typecheck, commerce and storefront tests, both builds and depcheck pass; not committed |
| 2026-12-07 | Storefront crash "Cannot read properties of undefined (reading 'branches')": in the server render React Query does not fetch, so `isLoading` is false while `data` is still undefined; the store layout, item, order and invitation pages now wait on `isPending`; the item page shows not-found for an unknown kind and a notice when the store has no branch | storefront typecheck and 13 tests pass; not committed |
| 2026-12-07 | Catalog pictures, as asked by the owner: species listings get catalog pictures (`species_listing_images`, migrations 0049–0050 with RLS; `POST /livestock/listings/:id/images`, `DELETE /livestock/listings/images/:imageId`; `images` on `SpeciesListing`; Pictures card and thumbnails in web-admin; `app_store_catalog`/`app_store_item` now return listing pictures). Licensed Wikimedia Commons photos (CC0, PD, CC BY, CC BY-SA) in `apps/web-storefront/public/catalog/` with `manifest.json` and `CREDITS.md` (119 files: 185 of 274 livestock names and 8 of 178 products have a specific photo, the rest a category photo); `pnpm catalog:images <slug>` attaches them through S3 with audit rows, skipping items that already have pictures; attached to pethub (178 products, 328 listings). `catalog` added to `RESERVED_SLUGS`. The owner decided not to show photo credits in the apps (2026-12-07); credits stay in `CREDITS.md` only, although CC BY/BY-SA licences ask for credit where a photo is shown. | RLS (21), livestock, commerce, catalog (50) and platform/OpenAPI (9) tests pass; typecheck and depcheck pass; not committed |
