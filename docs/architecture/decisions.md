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

**Status:** Accepted (Milestone 2; details in ADR-020)

Platform administration (spec §15) is a route group in `web-admin` that needs a platform role and MFA, backed by `/api/v1/platform/*` routes. Tenant administrators never get platform permissions, and platform staff reach tenant data only through audited, time-limited support access.

**Why:** one web app is less to deploy at first. The API surface and permissions are separate from day one, so moving the UI to its own app later changes no API.

---

## ADR-007: Money in integer minor units, with currency on every amount

**Status:** Accepted

Amounts are `bigint` minor units plus an ISO 4217 code. Foreign-currency transactions store the rate and the base-currency amount. Rounding happens once, at defined points (line total, tax, document total), with rules tested.

---

## ADR-008: Customers own their app data; shops see it through share grants

**Status:** Accepted (built in Milestone 10a, see ADR-036; the CRM link with consent comes in 10b)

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

**Status:** Accepted (owner, 2026-12-05; built in Milestones 4a and 4b, see ADR-023 for the bridge)

The POS uses keyboard-wedge scanners, WebUSB, WebSerial and WebHID where Chrome supports them. A small local `hardware-bridge` agent on `127.0.0.1`, paired once with the POS, handles what the browser cannot reach (spec §12): network printers, Windows shared printers and the cash drawer behind them. It is a Node service with a Windows tray icon, with no dependencies (D-4b, 2026-12-05).

---

## ADR-012: BIR compliance is a first-class POS requirement

**Status:** Accepted in part (D-4, 2026-12-05): each tenant registers its own terminals with BIR; ABOS provides the features below (built in Milestone 4a, ADR-022). The details still need a tax adviser before the first live tenant.

Because ABOS launches in the Philippines, the POS design includes BIR invoice rules from Phase 2: per-terminal sequential numbering that never resets, pre-allocated blocks for offline sales, VAT breakdowns, senior citizen and PWD discounts, X- and Z-readings, an accumulated grand total and an electronic journal. Tax rules are data (per jurisdiction), so other countries can be added later (spec §18, Phase 7).

---

## ADR-013: Drizzle ORM with SQL migrations

**Status:** Accepted (owner, 2026-12-04)

Drizzle keeps queries close to SQL, works inside an explicit transaction with `SET LOCAL` for RLS, and lets migrations hold hand-written SQL for policies, triggers, partitions and grants. Prisma is the alternative; its RLS support is a workaround through extensions and its migrations handle custom SQL less naturally.

---

## ADR-014: Monorepo with pnpm workspaces

**Status:** Accepted (Milestone 1)

Layout follows spec §16, with `apps/`, `packages/` and `infrastructure/`. The spec's `services/` folder is not created until a module is extracted (ADR-002). `pnpm -r` runs scripts in dependency order; Turborepo was left out until build times justify it. `.npmrc` sets `node-linker=hoisted` now, because Expo (Milestone 10) resolves most reliably from a hoisted tree. Module boundaries are checked by dependency-cruiser (`pnpm depcheck`).

---

## ADR-015: Identity tables sit outside RLS

**Status:** Accepted (Milestone 1)

`users`, `sessions`, `refresh_tokens`, `user_tokens`, `mfa_recovery_codes` and `idempotency_keys` have no `tenant_id`: a person exists once and can belong to many businesses. Sign-in, token checks and session checks run before any tenant is known, so these tables have no RLS. Only the identity module and the idempotency interceptor query them, and the global catalog tables (`permissions`, `system_roles`, `system_role_permissions`) are read-only for the app role. The RLS coverage test lists exactly these nine tables; any other table without RLS fails it.

---

## ADR-016: Emailed tokens are derived, and only their hashes are stored

**Status:** Accepted (Milestone 1)

Verification, password-reset and invitation links carry `HMAC-SHA256(TOKEN_SECRET, purpose:id)`. The database stores only the SHA-256 of that token. The outbox event carries the record id, and the worker re-derives the token when it builds the email. A copy of the database, the outbox or the queue cannot produce a working link. Rotating `TOKEN_SECRET` invalidates outstanding links, which is acceptable for links that live one hour to seven days.

---

## ADR-017: Web sessions: memory access token, httpOnly refresh cookie, same-origin proxy

**Status:** Accepted (Milestone 1)

- Access tokens are 15-minute HS256 JWTs, but the API also checks the session row on every request, so sign-out and revocation take effect at once.
- Refresh tokens are random, stored hashed, rotated on every use, and grouped by session. A token replayed more than 10 seconds after its rotation revokes the whole session (theft detection). Inside those 10 seconds a second refresh is allowed, because two browser tabs refreshing at once is normal.
- Web: the refresh token is an `HttpOnly; SameSite=Strict; Path=/api/v1/auth` cookie. The browser calls only the web origin, and Next.js rewrites `/api/v1/*` to the API, so the cookie is first-party and no CORS is needed. Native apps ask for the refresh token in the body (`tokenDelivery: "body"`) and keep it in secure storage.
- MFA: TOTP (RFC 6238, one step of drift), each time step accepted once, the secret encrypted with AES-256-GCM (`MFA_ENCRYPTION_KEY`), and ten single-use recovery codes stored hashed.
- Registration and password reset answer the same way whether or not the email exists. Someone who registers with a known address gets an email saying so.

---

## ADR-018: Tenant creation and invitation acceptance are database functions

**Status:** Accepted (Milestone 1)

A new tenant has no members yet, and an invitee is not a member yet, so RLS (rightly) refuses the inserts these steps need. Two `SECURITY DEFINER` functions own them: `app_create_tenant` (verified email required; creates the tenant, the owner membership, the system roles from their templates, the first branch and its store) and `app_accept_invitation` (pending and unexpired; the signed-in user's verified email must match). The functions check the caller themselves through `app_user_id()`. The outbox relay works the same way (`app_outbox_claim`, `app_outbox_mark_published`), so the app role never reads other tenants' events. Every other write goes through RLS.

The owner is a membership flag (`is_owner`) holding every permission, not a role. A trigger stops the owner membership from being demoted, suspended or removed. A second trigger blocks privilege escalation: through the app role, only the owner can grant a role or permission they do not hold.

---

## ADR-019: Entitlements are data, enforced in the database and the API

**Status:** Accepted (Milestone 2)

The feature and limit keys live in code (`FEATURES` and `LIMITS` in `packages/contracts/src/entitlements.ts`) and `pnpm db:migrate` syncs them into `entitlement_keys`. Plans, their entitlements and per-tenant overrides are rows that the control plane edits, so prices and limits change without a deploy (D-10). Each tenant has one `tenant_subscriptions` row; tenant creation starts a trial on the plan marked `trial_default`.

- **State:** `app_subscription_state()` derives trialing, active, past_due, expired, canceled or none from status and dates. A paid period that ends keeps the tenant live as past_due for 7 days. Only live states turn features on. Settings, people, the audit log and the plan page keep working when a subscription lapses, so the business can always see its data and pay.
- **Features:** `app_feature_enabled()`: an unexpired override wins, then the plan. Tenant routes declare a feature in `TenantScope.run`; a missing one answers `feature_not_in_plan` (403), or `subscription_inactive` (402) when the subscription is not live. RLS write policies on catalog tables also check `app_has_feature('inventory')`, and custom roles need `access.custom_roles`.
- **Limits:** `app_tenant_limit()` (override, then plan; a missing key is 0; null is unlimited) and `app_usage()`. A trigger on branches, warehouses and invitations checks the limit inside the same transaction, after an advisory lock per tenant and key, so two concurrent inserts cannot both pass. Every plan lists every limit; the trial plan must allow at least one of each.
- **Not metered yet:** periodic meters (AI requests, devices, storage) arrive with the modules that use them.

**Why:** checking in SQL means no code path can forget the check, and the database handles concurrency. Keys in code keep the API and the web app type-checked against the same list.

---

## ADR-020: Platform staff and support access

**Status:** Accepted (Milestone 2)

Platform staff are `platform_staff` rows (platform_admin, support, billing) with permissions from `PLATFORM_ROLES`, granted only from the command line (`pnpm platform:grant <email> <role|revoke>`). Every `/api/v1/platform/*` route runs through `PlatformScope`, which needs a staff role, a session signed in with MFA, and the route's platform permission. Platform RLS policies let staff read tenants, memberships and subscriptions, and write only platform tables. Their actions are audited as `platform.*` both in the platform log and in the affected tenant's own audit log.

Staff reach a tenant's business data only through a support access grant: a reason, at most 4 hours (a CHECK constraint), revocable but never editable. While a grant is live, `app_is_member()` is true for that staff member, and `TenantScope` limits them to GET requests, MFA sessions, and permissions ending in `.read`. The tenant sees each grant in its audit log.

**Why:** support is a common need, and a time-limited, audited, read-only window is safer than shared accounts or a general bypass. The app role has no BYPASSRLS anywhere.

---

## ADR-021: One ledger writer in the database, weighted average cost

**Status:** Accepted (Milestone 3)

Every product stock change goes through one `SECURITY DEFINER` function, `app_post_movement()` (migration 0006), called in the caller's transaction by the inventory module's `LedgerService`. Procurement and the spreadsheet import use that service; they never write stock tables. The function:

- checks the tenant, membership, the permission that the source document needs (`inventory.adjust`, `inventory.transfer` or `procurement.receive`) and the plan features, because a definer function bypasses RLS;
- checks the movement type against its source document, which must exist in the same tenant; that a lot is given exactly when the product tracks expiry; and that services never hold stock;
- locks the `inventory_balances` row (`FOR UPDATE`), so concurrent postings for one variant and warehouse queue up, and refuses to go below zero for the variant or the lot (`insufficient_stock`);
- values stock added at the given value or cost (or the current average, then the last cost), and stock removed at the **weighted average cost** of that variant in that warehouse. Removing the last unit removes all remaining value, so no rounding residue stays behind;
- writes the insert-only movement with the balance after it, and emits `inventory.low_stock` when a removal crosses the reorder level.

The app role cannot insert movements, change quantities or values in balances (it may set only reorder levels, through column grants), or write lot balances and document sequences. Triggers refuse UPDATE and DELETE on movements, posted adjustments, purchase returns and lots, even for the schema owner. Corrections are new documents (an adjustment or a count), never edits.

Choices that follow from it:

- **Documents and movements:** an adjustment's lines are its movements, and its total is their sum, so the header never needs updating. Document numbers (`ADJ-`, `TRF-`, `CNT-`, `PO-`, `SHP-`, `GRN-`, `RTN-`) come from `app_next_number()`, per tenant and kind.
- **Transfers:** two steps. Dispatch removes stock at the sender's average cost; the value is in transit until it is received. Receive adds the full sent value at the destination, then removes any shortage at the destination's average cost as `transfer_shortage`, so the loss is visible in the ledger.
- **Receipts:** accepted quantities enter stock at line cost plus their share of the landed costs (freight, duties, brokerage, insurance, handling), split by value or by quantity with largest-remainder rounding, so the shares add up exactly. Rejected quantities never enter stock.
- **Purchase returns:** stock leaves at average cost (`stockValue`); the supplier owes the receipt's unit cost back (`creditTotal`). Finance (Milestone 5) books the difference.
- **Lots:** first expired, first out, when no lot is named. Lots carry quantity only; cost is averaged per variant and warehouse.

**Why:** a single writer in the database makes the ledger invariants (balance equals the sum of movements, never negative, insert-only) hold for every code path, including ones not written yet. Weighted average is the domain model's default (domain-model.md §5) and suits shops that restock the same items often; FIFO costing stays an open option.

**Consequences:** callers pass quantities as exact decimals (thousandths) and values as integers; the API does that arithmetic with integers and BigInt. Offline POS sales (Milestone 4b) will need a reconciliation path, because this function refuses negative stock.

---

## ADR-022: POS sales are priced by the server and numbered per terminal by the database

**Status:** Accepted (Milestone 4a; decisions D-3 sales part and D-4, 2026-12-05)

A sale is completed in one API call and one transaction: the API prices the cart, checks the payments, takes the terminal's next invoice number, writes the sale, its lines and payments, and takes stock out through the inventory ledger (ADR-021). Nothing the client computes is trusted; it shows totals from `POST /sales/quote`, which runs the same pricing without writing.

- **Pricing** (pure functions, now in `packages/contracts/src/pos-pricing.ts` so the offline till shares them; ADR-023): prices include VAT. The unit price is the branch price, else the variant price. A line gets the manual discount if the cashier has `pos.discount`, else the best promotion it qualifies for (percent or amount off each unit, by scope, minimum quantity, dates and branch). VAT is the VAT inside the line's net amount, for VAT-registered tenants and VAT-class products. All rounding is half up on integers.
- **Senior citizen and PWD** (RA 9994, RA 10754): on lines the cashier marks, for a VAT-registered seller and a VAT item, the VAT is removed first and the discount (20% by default) is taken from the VAT-exclusive price; the line becomes a VAT-exempt sale. It does not stack with promotions or manual discounts. The holder's ID number and name are stored on the sale. Which goods qualify is left to the tenant and its tax adviser.
- **Payments** are recorded, not taken (D-3): cash, card on the shop's own terminal, GCash, Maya, QR Ph, bank transfer and other, each non-cash one with a reference. Only cash may exceed the amount due; the excess is change. A gateway interface exists and answers `provider_not_configured`.
- **Numbers (BIR, ADR-012, D-4):** each terminal has its own invoice, return and Z-reading counters in `pos_terminal_sequences`, written only by `app_pos_next()` (a definer function that checks the tenant, the permission for the kind and the `pos` plan feature). Insert triggers make each sale, return and Z reading carry the number just issued in the same transaction, so numbers are unique, gap-free (a failed sale rolls its number back) and never reset.
- **Records:** sales, lines, payments, returns, return lines, cash movements and Z readings are insert-only. A sale changes once, when it is voided, and only its void columns may change; a cash session changes once, when it is closed.
- **Voids** are allowed only while the sale's cash session is open and before any return; the stock goes back at exactly the value it left at. **Returns** have their own numbers, refund each line's share of what was paid (proportional, with the last units refunding exactly what is left, so the VAT breakdown reverses exactly), and put restocked goods back into the returning terminal's warehouse at the cost they left at, lot by lot. Damaged goods are refunded without restocking.
- **Readings:** an X reading is computed for one cash session at any time and stored nowhere. A Z reading covers a terminal's sales and returns since the previous Z (by invoice and return number, not by time), needs no open session, and is stored with its totals. Its closing grand total is the opening one (the previous Z's closing total) plus net sales. Net sales are sales after discounts, the senior/PWD VAT exemption, and returns. Voided sales are counted apart and excluded.
- **Visibility:** POS rows are visible per branch (`app_pos_visible`: the caller's branch access, or support with a live grant). Writes check the permission (`pos.sell`, `pos.void`, `pos.refund`, `pos.z_reading`, `pos.manage`) and the `pos` feature in RLS as well as in the API. POS writes require an `Idempotency-Key`, so a retried sale is replayed, not sold twice.

**Why:** server-side pricing keeps discounts, VAT and the senior/PWD rules consistent and auditable; per-terminal numbering in the database is what BIR's sequential, non-resetting invoices need, and holds even for code paths not written yet.

**Consequences:** online sales refuse to oversell (`insufficient_stock`). Offline sales (Milestone 4b) need invoice numbers allocated to the terminal in advance and a reconciliation queue for stock that sold out elsewhere. The definition of the accumulated grand total and of which goods qualify for the senior/PWD discount must be confirmed with a tax adviser before the first live tenant.

---

## ADR-023: Offline sales take numbers from pre-issued blocks and settle through a reconciliation queue

**Status:** Accepted (Milestone 4b; owner decisions 2026-12-05: reconciliation queue, 72 hours and 500-number blocks, Node bridge with a tray, a text and CSV journal per terminal and day)

A terminal can be set to sell offline (`pos_terminals.offline_enabled`). Such a terminal numbers every sale itself, online or not, from blocks of its invoice numbers issued in advance; when the till is back online it sends its queued sales, each recorded on its own.

- **Blocks:** `app_pos_allocate_block(terminal, size)` (a definer function: tenant, `pos.sell`, the `pos` feature, an active offline terminal) advances the terminal's invoice counter by the block size and records the range in `pos_invoice_blocks`. Online and offline numbers come from the same counter, so they stay unique and ascending. The till keeps at least 100 numbers: `POST /pos/terminals/:id/invoice-blocks` issues another 500 below that.
- **Sale numbers:** on an offline terminal the sale insert trigger accepts a number only if it is inside one of the terminal's blocks and not cancelled; `sales_invoice_key` keeps it unique (`number_unavailable`). Other terminals keep ADR-022's rule (the number just issued). `clientUuid` makes a repeated sale return the first one.
- **Cancelled numbers:** a number that will never be used (a lost till, a sale refused at sync) is cancelled in `pos_number_cancellations` (`pos.manage`; the trigger refuses ranges outside the blocks, on a sale or already cancelled). Turning offline selling off cancels every number above the highest one used or cancelled.
- **Sync** (`POST /pos/offline-sales`, up to 50 sales, each in its own transaction, answered created, duplicate or rejected): the till's unit prices and its promotion and manual discount amounts are taken as given (capped at the line), because the sale already happened; VAT and the senior/PWD discount are recomputed with the shared pricing code; the sale is refused if the server's total differs from the till's. The cashier who rang it up (`cashierUserId`) must hold `pos.sell`, and `pos.discount` for manual discounts. The sale's time must fall within its cash session (5 minutes' clock skew allowed); the 72-hour offline limit is enforced by the till.
- **Reconciliation queue** (`pos_exceptions`, `pos.reconcile`): offline sales are always accepted, and the stock ledger never goes negative. Stock is taken up to what is on hand and the rest becomes a `stock_shortfall`; a sale into a closed session is a `late_sale`; a till price different from today's server price is a `price_difference`. A shortfall is settled by taking the stock now (`posted_from_stock`, after a transfer or receipt) or by recording it as found and taking it (`stock_found`, an adjustment with reason found, which also needs `inventory.adjust`); `app_post_movement` lets `pos.reconcile` post a sale movement for this. The others are acknowledged. A sale with an open shortfall cannot be voided or returned. `pos_exception.opened` and `pos_exception.resolved` (with the cost taken) are outbox events for finance.
- **Z reading:** an offline terminal's Z ends at the highest invoice number on a synced sale. Every number since the previous Z must be on a sale or cancelled, else `sync_pending`; the Z covers numbers, so a sale synced late lands in the next Z.
- **Electronic journal:** `GET /pos/terminals/:id/e-journal?date=&format=txt|csv` gives every invoice, return slip and Z reading of one terminal on one business date (branch time zone) as printed (48 columns), in issue order, or as CSV with one row per document line. After each Z reading the day's journal is stored in both formats in file storage (`e_journal_files`, one row per Z and format, with SHA-256); a download serves the stored copy while nothing on that day has changed since, else builds it afresh.
- **Hardware bridge** (`apps/hardware-bridge`, ADR-011): listens on 127.0.0.1:57700 only and refuses other Host headers; answers browsers only from configured origins (CORS with Private Network Access). A till pairs by entering a six-digit code shown on the computer (5 minutes, 5 tries) and gets a secret. Print and drawer jobs are signed with HMAC-SHA256 over timestamp, nonce and the body's hash, within 60 seconds, each nonce once. Printers are a raw TCP port, a Windows shared printer (`copy /b`) or a device path. Scales stay on WebSerial in the browser.

**Why:** the owner chose to accept every offline sale and settle stock afterwards rather than block the till; pre-issued blocks keep BIR numbering sequential without a server round trip; shared pricing code makes the server's check of the till's total exact.

**Consequences:** a till that loses unsynced sales leaves a gap that holds the next Z until a manager cancels those numbers. Prices and promotions offline are as of the last pack. Secrets of paired tills sit in the bridge's configuration file in the user profile, readable by that Windows user.


## ADR-024: Customers own two insert-only ledgers, loyalty points and account, written only by the database

**Status:** Accepted (Milestone 5a; owner decisions 2026-12-05: earn and redeem points, credit sales with limits and terms, wholesale price lists)

- **Customers** (`customers`, `customer_addresses`, plan feature `crm` on every plan): a code from the tenant's document sequence (`CUS-000001`), kind (person or business), classification (retail, wholesale, VIP, breeder, reseller, other), TIN, one default address, marketing consent with its timestamp, preferred channel. The email is unique per tenant. Customers are archived, never deleted; a customer who holds points or owes money cannot be archived (`balance_outstanding`). The till finds and quickly adds customers with `pos.sell`; everything else needs `customers.read` / `customers.manage`. A trigger checks the column-level permissions: credit columns need `customers.credit` and the `wholesale` feature, the price list needs `price_lists.manage`.
- **Balances** (`customer_balances`: points and account, one row per customer) are kept only by two definer functions, under a row lock, in the same transaction as the ledger row, as with stock (ADR-004, ADR-021).
- **Loyalty** (`loyalty_settings`, `loyalty_transactions`): the shop sets the amount spent per point (`earn_amount`), the value of a point, an optional expiry in months and a minimum to redeem. A sale earns floor((total − points paid) / earn amount). Points pay at the till as a tender (`points`, whole points only, at least the minimum). `app_post_points()` checks the permission per kind (earn and redeem `pos.sell`; reversals `pos.void` or `pos.refund`; adjustment and opening `loyalty.manage`) and refuses a negative balance (`points_insufficient`), except when taking back earned points. **Expiry is first in, first out:** points due to expire = max(0, min(points earned whose date has passed − all points ever taken out, balance)); reads subtract it (`app_loyalty_due`), and the next posting writes the `expiry` row and a `loyalty.points_expired` event.
- **Customer accounts** (`customer_account_entries`, `customer_payments`, `customer_payment_allocations`, plan feature `wholesale`): a customer with a credit limit, terms in days and no credit hold can pay with the `account` tender; the sale posts a `charge` due on the branch's business date plus the terms. `app_post_account()` refuses a charge without credit (`credit_unavailable`) or past the limit (`credit_limit_exceeded`), under the balance lock, so two tills cannot overrun it together. Debits are charges, opening balances and debit adjustments; every credit (void, return credit, write-off, payment) names the debit it reduces, and cannot exceed what is open on it (`allocation_invalid`). A **collection** (`CR-000001`, `customers.collect`) is allocated to open items oldest due first, or as the cashier chooses; voiding it (`customers.credit`) reverses its entries and reopens the items. Aging buckets (current, 1–30, 31–60, 61–90, over 90 days past due) come from the open amounts.
- **Sales and returns:** the sale stores `customer_id`, points earned and points redeemed; the invoice's customer name, TIN and address default to the record. Voiding a sale voids its charge (only while nothing has been paid on it, else `sale_not_voidable`), takes back points earned and gives back points redeemed. A return refunds **points first** (whole points, up to the points paid on the sale and not yet returned), **then the account** (up to what is still open on the sale's charge), and the rest by the refund method; earned points come back in proportion: cumulative reversal = round(earned × cumulative refund / sale total).
- **Price lists** (`price_lists`, `price_list_items`, `wholesale`): a list holds prices per variant with a minimum quantity, so a variant has volume tiers; a customer on a list pays the highest tier their line reaches instead of the branch price, and no promotion applies to that line. The sale line keeps `price_list_id`.
- **Offline tills** carry no customers: a queued offline sale with points or account payments is refused at sync.

**Why:** points and credit are money owed in either direction; the same insert-only ledger and definer-function pattern as stock keeps balances exact under concurrent tills and leaves an audit trail. Points-first refunds stop a customer turning points into cash.

**Consequences:** aging is computed from today's open amounts (an "as of" date moves the due-date cut-off, not the payments). Finance (Milestone 5b) posts the journals for these documents in the same transaction as the document, not from the events (ADR-025).

## ADR-025: The books are posted in the same transaction as the document, by one database function

**Status:** Accepted (Milestone 5b; owner decisions 2026-12-05: accrual with a Philippine SME chart, automatic posting, manual journals, a monthly lock; 5b is the books and 5c the reports; simple expenses with a receipt photo; supplier payments with aging; documents in a locked month post on the first open day)

- **Chart of accounts** (`gl_accounts`, plan feature `finance` on every plan): each tenant is seeded with 65 accounts (codes 1000–7000) and 16 expense categories by `app_seed_finance()` when the tenant is created. An account has a type (asset, liability, equity, revenue, expense) fixed by its subtype; the accounts that postings use carry a `system_key` (cash on hand, inventory, output VAT, sales, cost of sales, …) and cannot be archived. Shops add, rename and archive their own accounts (`accounts.manage`); a used account keeps its type.
- **Journals** (`journal_entries`, `journal_entry_lines`, insert-only): every entry is written by `app_post_journal()`, which drops zero lines, refuses an entry whose debits and credits differ (`journal_unbalanced`) and numbers it `JE-000001`. An entry names its source document and event (`post`, `void`, `dispatch`, `receive`, `pay`, `close`, `resolve`, `reverse`); one entry per source and event, so a retried document cannot post twice. Corrections are reversing entries (`app_reverse_journal()`, once per entry). The application role cannot insert journal rows directly. Journals and balances are readable with `finance.read`.
- **Automatic posting** (`apps/api/src/finance/posting.ts`), perpetual inventory: each document service calls its posting builder inside its own transaction, so the document and its entry commit together.
  - Sales: tenders debit the account of their method (cash on hand; card receivables; e-wallets for GCash, Maya and QR Ph; cash in bank for transfers and checks; loyalty liability for points; receivables for the account tender); sales and output VAT are credited; cost of sales from the sale's movements; points earned × point value as loyalty cost against loyalty liability. Voids reverse the entry. Returns debit sales returns and output VAT and credit points, account and the refund method in the same order as the refund (ADR-024); restocked goods go back to inventory.
  - Cash session close: the difference between counted and expected cash goes to cash short and over. Pay-ins and pay-outs post nothing (they stay in cash on hand).
  - Customer accounts and loyalty: collections, their voids, opening balances (opening balance equity), adjustments (other income or bad debts), points adjustments (loyalty cost) and expiry (loyalty expired).
  - Stock: adjustments post against the account their reason names (opening: opening balance equity; damaged, expired, lost, theft: inventory losses; internal use and samples; found: inventory gains); counts against gains or losses; transfers through inventory in transit, with shortages to losses; resolved offline shortfalls to cost of sales.
  - Procurement: a goods receipt debits inventory and credits goods received not invoiced (GRNI) and accrued landed costs, the rounding to purchase price variance (PPV). A supplier invoice clears GRNI for its receipts (less returns made before it), puts the price difference to PPV, debits input VAT and credits accounts payable; an invoice without receipts clears accrued landed costs. A purchase return credits inventory at stock value and debits AP when the receipt is invoiced (a supplier credit), otherwise GRNI.
- **Expenses** (`expense_categories`, `expenses`, `EXP-000001`, `expenses.manage`, which branch managers also hold): a category maps to an expense account; an expense has a branch, an amount with input VAT and an optional receipt photo in object storage. Paid now from a cash, bank or e-wallet account, or left as a bill (bills payable) and paid later. There is no approval step; a void reverses its entries.
- **Payables** (`supplier_payments`, `supplier_payment_allocations`, `supplier_payment_credits`, `PV-000001`, `payables.pay`): a payment allocates money plus supplier credits to open invoices, oldest due first or as chosen, never more than is open (`allocation_invalid`); a void reopens them. An invoice with payments cannot be voided (`invoice_has_payments`). Aging per supplier and for unpaid bills uses the same buckets as receivables. Expanded withholding tax is a manual journal for now.
- **The month lock** (`finance_settings.locked_through`, a month end in the past, `periods.lock`): manual journals, expenses and supplier payments dated on or before it are refused (`period_locked`). Entries from shop documents (sales, receipts, invoices, …) are never refused: they are dated the first day of the first open month and keep the document's date in `original_date`. Moving the lock back is allowed and audited.

**Why:** posting in the same transaction keeps the books equal to the documents at every commit, with no relay lag, no replay logic and no window where a report disagrees with stock or cash. One database function as the only writer gives the same guarantees as the stock ledger (ADR-004, ADR-021). Shifting automatic entries instead of refusing them keeps the till and the receiving dock working while the books stay closed.

**Consequences:** a document whose posting fails (for example an unbalanced entry from a bug) fails as a whole. Documents created before Milestone 5b have no entries; a tenant starting the books records opening balances by manual journal. The loyalty liability is valued at the point value when points move, not revalued later. Card and e-wallet settlements to the bank are manual journals. Reports (P&L, balance sheet, cash flow, branch profitability, sales and VAT summaries) read these tables in Milestone 5c.

## ADR-026: Finance reports are computed on request from the journal lines and the POS documents

**Status:** Accepted (Milestone 5c; owner decisions 2026-12-05: basic and advanced reports by plan, direct cash flow, unassigned overheads with an optional spread, comparisons with CSV and print)

- **Where the numbers come from:** the statements (profit and loss, balance sheet, cash flow, branch profitability) read `journal_entry_lines` (ADR-025) and nothing else, so they always agree with the trial balance. The sales summary reads the POS documents (sales, lines, payments, returns) on each sale's business date in its branch's time zone, with the same definitions as the X and Z readings (ADR-022): net sales = gross − discounts − VAT exemption − returns; voided sales are counted apart. The VAT summary reads sales and returns for output VAT, recorded supplier invoices (invoice date) and expenses that are not voided (expense date) for input VAT, per calendar month for the whole business, and shows the movement on the output and input VAT accounts beside them to reconcile.
- **Profit and loss:** revenue and other income as credit − debit (sales returns are negative revenue), cost of sales and expenses as debit − credit; gross profit, operating profit and net profit. Optional branch filter (lines without a branch are left out).
- **Balance sheet** at a date: assets, liabilities and equity by subtype. The books have no closing entries, so profit from the start of the fiscal year (`finance_settings.fiscal_year_start_month`) to the date is the "Profit for the year" line, and profit before that is added to the retained earnings row. `difference` (assets − liabilities − equity) is always computed and shown.
- **Cash flow, direct method:** for every entry that moves a cash, bank or e-wallet account, the other lines of the entry say why: document entries by their source (sales, returns, collections, loyalty → received from customers; supplier documents → paid to suppliers; expenses → operating expenses), manual entries by the other account (property and equipment, other investments, loans, owner's equity, taxes on the VAT accounts, receivables and revenue → customers, payables → suppliers, expense accounts → expenses). Moves between cash accounts cancel out. Opening + net change = closing in every column.
- **Branch profitability:** one column per branch, "Unassigned" (lines without a branch) and the total. With `allocate=true` the unassigned net is spread over the branches by their share of revenue (largest remainder, so the parts add up); the Unassigned column carries the opposite and the total is unchanged.
- **Comparisons:** "previous" is the same number of whole months before (or the same number of days for a partial month); "last year" is the same dates a year earlier, month ends kept as month ends. For the balance sheet, "previous" is the month end before (or one month earlier).
- **Access:** `finance.read` for every report except the sales summary, which also takes `pos.read` (managers) and sees only visible branches. Plan features: `reports.basic` (every plan) for P&L, balance sheet, sales and VAT summaries; `reports.advanced` (Professional and up) for cash flow, branch profitability and any comparison. Periods are at most three years.
- **Output:** JSON from the API; the web builds the CSV downloads and a print layout (browser Save as PDF).

**Why:** a shop's volume (thousands of lines a month) is small enough to aggregate on request with the existing indexes, so there are no summary tables to keep in step and no lag. Reading the statements only from the journal keeps one source of truth.

**Consequences:** reports for periods before Milestone 5b show only manual journals. If report volume grows, monthly balance snapshots per account can be added behind the same API. BIR forms (2550M/Q, 1601-EQ) are not produced; the VAT summary is the working paper for them until the tax adviser confirms the format.

## ADR-027: Livestock is a batch ledger with a cost pool, written only by the database

**Status:** Accepted (Milestone 6a; owner decisions 2026-12-05: both mortality policies with "expense" as the default, quarantine required by default and waivable per species group)

- **Batches:** a livestock batch is one intake of one species listing in one warehouse (`livestock_batches`, `LB-000001`). It carries `on_hand` and `value` (its cost pool) as caches of the ledger, and a status: `quarantine`, `saleable`, `on_hold`, `sick` or `depleted`. Only `saleable` stock may be sold (Milestone 6b). `depleted` is set and cleared by the ledger alone: when `on_hand` reaches zero, and back to the earlier status when a void restores heads. Every status change writes a `livestock_status_events` row (insert-only).
- **Positions:** `livestock_positions` holds the heads per batch and tank (tank may be null: "not in a tank"). The tank must belong to the batch's warehouse and be active to receive heads. A tank with heads cannot be retired (`tank_not_empty`).
- **The ledger:** `livestock_movements` is insert-only and written only by `app_post_livestock()`, a SECURITY DEFINER function that checks permission, plan feature and source, locks the batch, updates the position, values the movement, keeps the status and inserts the row with `on_hand_after` and `value_after`. Movement types in 6a: `opening`, `mortality`, `mortality_void`; 6b adds `receipt`, `sale`, `sale_void`, `return_in`, `transfer_out`/`transfer_in` and `write_down` (ADR-029).
- **Costing:** the batch's value is a cost pool. Under the **expense** policy a death takes the weighted-average value of the dead heads out of the pool and books it to livestock mortality losses (5030). Under the **absorb** policy the pool stays whole and the survivors carry the cost, unless the batch dies out, in which case what is left is booked as the loss. A void puts back exactly the value the mortality took. The policy is per tenant (`livestock_settings.mortality_policy`, changing it needs `accounts.manage`) and is recorded on each mortality, so changing it never revalues history.
- **Books:** an opening batch debits livestock inventory (1220) and credits opening balance equity; a mortality debits 5030 and credits 1220 on the day it happened; a void reverses on today's date. The accounts are seeded for every tenant by trigger.
- **Quarantine:** new stock enters `quarantine` for the effective days of its species group (per-group policy, else the tenant default, 14 days), unless the group is waived. Leaving quarantine before `quarantine_until` needs `livestock.quarantine.release_early` and a reason (`quarantine_not_complete` otherwise).
- **Individual animals:** a listing with `individual_tracking` has one `livestock_items` row per head (tag, sex, hatch date, parents). A mortality on such a batch names exactly one item, which becomes `dead`; a void makes it `alive` again; the database checks that live items equal `on_hand`.
- **Guards:** INVOKER triggers refuse direct changes the app should not make: setting or leaving `depleted`, inserting a batch that is not empty, a second void, a void without `livestock.adjust`, a policy change without `accounts.manage`.

**Why:** the same pattern as the stock ledger (ADR-004, ADR-021): one writer in the database keeps balances, positions, statuses and values equal to the movements at every commit. A cost pool per batch matches how a shop thinks about a bag of fish, and gives the absorb policy its meaning (the survivors cost more).

**Consequences:** livestock cannot be received on POs, sold or moved between tanks until Milestone 6b. Weighted-average rounding remainders stay in the pool and leave with the last heads.

## ADR-028: Species knowledge is curated by platform staff, cited per fact, and published as versions

**Status:** Accepted (Milestone 6a; owner decision 2026-12-05 for D-8: build the curation tools, seed nothing)

- **Working copy and versions:** `species` is the working copy edited by platform staff with `platform.knowledge.manage` (the new `knowledge` platform role). Publishing (`platform.knowledge.publish`) writes the fields and citations as one insert-only `knowledge_versions` row and bumps `published_version`. Tenants read only the latest published version; a species never published is invisible to them (RLS), and archiving hides it from new listings but keeps existing ones working.
- **Citations:** every fact group with a value (taxonomy, water type, temperature, pH, hardness, salinity, diet, temperament, adult size, minimum tank, care level, group size, reef safety, compatibility, legal) needs at least one citation to a `knowledge_sources` row before publishing (`facts_uncited`). Missing facts stay empty; nothing is invented.
- **Listings:** a tenant's `species_listings` row is what it sells: its own code, name, size grade and price, linked to a published species or, for something not in the global list, a species group and a scientific name of its own.
- **No seed data:** the list starts empty; staff add species from cited sources.

**Why:** the spec forbids inventing care facts (CLAUDE.md). Versioned, cited knowledge lets AI (Milestone 8) quote facts with their sources and lets tenants see what changed.

**Consequences:** until staff curate species, tenants use listings without a linked species. There is no second-person review on publishing yet.

## ADR-029: Livestock is traded from batches: received with dead-on-arrival claims, sold first in first out, never returned to saleable stock

**Status:** Accepted (Milestone 6b; owner decisions 2026-12-05: DOA as a supplier claim, FIFO with cashier override, offline sales reconciled, returns refunded without restocking)

- **Purchase orders and receipts:** a PO or goods receipt line has exactly one of a product variant or a species listing. Livestock lines are whole heads with a unit cost and no lots. A receipt line records heads accepted, rejected and **dead on arrival**, and the tank the accepted heads go into. Posting creates one batch per accepted line (`origin = 'purchase'`, in quarantine unless the species group is waived), valued at goods plus its share of landed cost, writes a `receipt` movement for live heads only, and creates tagged animals for individually tracked listings. Dead and rejected heads never enter stock: they are a claim against the supplier, shown on supplier performance (count, rate and value at unit cost) and announced by a `livestock.dead_on_arrival` event. The receipt journal debits livestock inventory (1220) beside stock inventory; GRNI, accrued landed costs and purchase price variance work as for stock (ADR-025).
- **Selling:** a POS line is either a product line or a livestock line (`listing_id` and `batch_id`, and `item_id` for a tracked animal; a CHECK allows exactly one of variant or batch). Without a batch the server takes the **oldest saleable batches** at the till's warehouse (by acquisition date) and splits the line into one priced line per batch; the cashier may name a batch, a tank or an animal instead. Batches in quarantine, on hold or sick are never offered, and `app_post_livestock()` refuses a `sale` movement from a sale on a batch that is not saleable (`batch_not_saleable`). Livestock lines take the listing's shelf price; promotions and customer price lists do not apply. Cost of sales is the weighted-average value of the heads taken (ADR-027). A void writes `sale_void` movements that put the heads (and a tracked animal) back.
- **Offline:** the offline pack carries the saleable batches at the till's warehouse. On sync, a line whose batch is no longer saleable or lacks the heads is recorded without stock and opens a `stock_shortfall` exception naming the listing and batch. The manager settles it by taking the heads from any batch of the listing at that warehouse, whatever its status, because the animals already left (`pos_exception` source), or acknowledges that they cannot be traced (a note is required). `stock_found` does not apply to livestock.
- **Returns:** livestock is refunded but never restocked as saleable. By default the cost stays in cost of sales (a loss). Optionally a returned live animal goes into a **new quarantine batch** (`origin = 'return'`, quarantine even where the group is waived) at its share of the original sale cost, through a `return_in` movement; the return journal moves that value from cost of sales back to livestock inventory.
- **Tank transfers:** `livestock_transfers` (`LT-`, insert-only, `livestock.transfer`) move heads of one batch between tanks of its warehouse (or in and out of "no tank") through a pair of `transfer_out` / `transfer_in` movements of equal value; a tracked animal's tank moves with it. Value and head count of the batch do not change.
- **Write-downs:** `livestock_write_downs` (`LW-`, insert-only, `livestock.adjust`) take value off a batch's cost pool without changing its heads (at most its current value), through a `write_down` movement of quantity zero, booked to livestock write-downs (5040) against livestock inventory.
- **One writer:** every new movement type goes through the 10-argument `app_post_livestock(batch, tank, item, type, quantity, in_value, source_type, source_id, source_line_id, to_tank)`, which checks the source document line (receipt line still in draft, sale line, open exception, return line, transfer or write-down row) and the permission for that source.

**Why:** a bag of fish is bought, quarantined and sold as a batch; selling the oldest saleable heads first keeps quarantine meaningful and the cost pool honest. Dead-on-arrival is the supplier's problem, not shop mortality. A returned animal may carry disease, so it never goes straight back on display.

**Consequences:** livestock profitability per batch can now be computed from receipt, sale, mortality and write-down movements (Milestone 7 reports). Supplier claims are recorded but not yet turned into debit notes. Livestock is not returned to suppliers; the supplier return flow refuses livestock lines.

## ADR-030: Aquatic care: water judged against knowledge-based ranges, maintenance on schedules, treatments that cost through both ledgers

**Status:** Accepted (Milestone 7a; owner decisions 2026-12-05: Milestone 7 split into 7a care and 7b breeding; aquarium-type profiles published by platform knowledge staff plus per-tank overrides; treatment doses from stock add their cost to the batch; bred offspring released saleable by default, for 7b)

- **Water parameters:** a fixed catalogue in `packages/contracts/src/care.ts` (temperature °C, pH, ammonia, nitrite, nitrate, phosphate and dissolved oxygen mg/L, GH dGH, KH dKH, salinity as specific gravity, conductivity µS/cm), each with a scale and step. Fixed units mean a reading and a range always compare.
- **Effective ranges (spec §3.4, domain model §8):** per tank and parameter, the intersection of the ranges of the published species stocked in the tank now (temperature, pH, hardness → GH, salinity) and of the tank's **aquarium-type profile**. When the known ranges do not overlap, the parameter has no range and is flagged as an incompatible mix. A shop's **override** (`tank_parameter_ranges`, `tanks.manage`) replaces the knowledge range for that tank; the conflict flag still shows. Without knowledge there is **no reference range**: ABOS never invents one.
- **Water profiles:** `water_profiles` are global knowledge curated exactly like species (ADR-028): a working copy, a source per range (`water_profile_citations`, `facts_uncited` otherwise), insert-only published versions in `knowledge_versions` (`entity_type = 'water_profile'`), archive instead of delete. A tank may point only at a published profile (trigger). Nothing is seeded.
- **Water tests:** `water_tests` (one test, several parameters, voidable once) and insert-only `water_readings`, each stored with the range it was judged against and its evaluation (`in_range`, `low`, `high`, `no_reference`). A test may cover every active tank of the same system group (one sump). A person entered it, so a value outside its range raises `water.out_of_range` at once; device readings (Milestone 12) must be confirmed before they alert.
- **Maintenance:** `tank_maintenance_schedules` repeat a task every N days; recording work that names a schedule moves its next due date to the work's date plus the interval (older work does not move it). `tank_maintenance_logs` are voidable once; a void puts the schedule back unless later work has moved it. Readings taken during the work become a water test linked to the entry, voided with it.
- **Health observations:** `health_observations` (`HO-`, insert-only, `health.record`) record signs from a fixed list (white spots, clamped fins, gasping…), severity, the animals affected and notes. They are observations, never a diagnosis, and change nothing by themselves.
- **Treatments:** `livestock_treatments` (`TR-`, `health.treat`) cover batches named or every batch in a tank, all in one warehouse; a batch is in at most one active treatment. Starting puts each batch in `sick` (quarantine keeps its end date). Doses (`treatment_doses`, insert-only) record the medication and the amount as the person gave it; ABOS suggests neither. A dose **from stock** moves the product out of the treatment's warehouse through `app_post_movement()` (type `treatment_use`, source `livestock_treatment`, first-expiry lots first) and adds its value to the treated batches with live heads, split by heads, through `app_post_livestock()` (type `treatment_cost`, quantity 0, value only). The journal debits livestock inventory (1220) and credits inventory. Closing records the outcome and, by default, returns batches still sick to the status they had before; deaths since the start come from mortality records.
- **Insights:** the mortality analysis (heads, head cost and booked loss by cause, listing and tank, with heads received per listing) and a care overview (latest out-of-range values per tank, maintenance due and overdue, active treatments, sick batches, severe observations in 7 days).

**Why:** thresholds must follow the animals actually in the tank (spec §3.4), and an invented threshold is worse than none. Medication is a real cost of the animals it was given to; putting it in the cost pool keeps batch margins honest, as landed costs do for receipts.

**Consequences:** a dose cannot be voided yet (a mistake is corrected with a stock adjustment and a write-down). Readings have no photos and no custom parameters. Notifications on events (out of range, maintenance overdue) are emitted but not delivered to people until notifications are built.

## ADR-031: Breeding: broodstock stays livestock, the nursery is work in progress with its own ledger and cost pool

**Status:** Accepted (Milestone 7b; owner decisions 2026-12-05: broodstock is a batch status; eggs and fry are work in progress until released; the pool takes feed and supplies from stock, direct costs and treatment doses; releases may be partial, with losses absorbed by the pool)

- **Broodstock:** a new batch status `broodstock`, counted and valued in the livestock ledger like any batch but never saleable (the POS and FIFO picking take only `saleable`). A whole batch moves there with a status change (`livestock.status`; from quarantine only when the quarantine is over or released early, and leaving broodstock needs a reason). Part of a batch is **set aside** (`POST /breeding/broodstock`, `breeding.manage`, `BA-`): a new broodstock batch (`source_batch_id`) receives the heads, or the named tagged animals one by one, with their share of the value through `app_post_livestock()` (`broodstock_out` / `broodstock_in`, source `broodstock_assignment`). Value stays in livestock inventory, so there is no journal. Never from quarantined or sick animals.
- **Pairs:** `breeding_pairs` (`BP-`) name a tagged sire and dam (`breeding_pair_parents` with `item_id`) or, for group spawners, whole broodstock batches. Parents must be broodstock. A pair is retired, never deleted.
- **Spawns and fry batches:** a spawn (`breeding_events`, `SP-`, `POST /breeding/events`) starts a `fry_batch` (`FB-`) of eggs or live-born fry in a tank. A fry batch is **not stock**: its count, stage, tank and cost pool change only through the insert-only `fry_batch_entries` (start, hatch, stage, loss, recount, transfer, feed_cost, direct_cost, direct_cost_void, treatment_cost, release, write_off). A SECURITY DEFINER trigger checks the permission, the plan and the entry, locks the batch and sets `count_after` and `value_after`; the batch row is derived in the same transaction (ADR-004). Hatching takes off the unhatched eggs; losses and recounts change heads only and leave the pool to the survivors.
- **The cost pool:** its value sits in the asset account **1230 Livestock in breeding** (`breeding_wip`). Feed from stock (`fry_feedings`) leaves inventory through `app_post_movement()` (`breeding_use`, source `fry_feeding`) and debits 1230. Direct costs (`fry_costs`, `breeding.costs`) are either **paid** from a cash, bank or e-wallet account or **allocated** from an expense already booked (that expense account is credited, so the cost moves into the pool); a void reverses the entry once. A treatment dose from stock is shared over the treated livestock batches and fry batches by heads; the fry share debits 1230 instead of 1220.
- **Release:** `POST /breeding/batches/:id/releases` (`breeding.release`, `FR-`) moves heads into a new livestock batch (`origin = bred`, `source_fry_batch_id`) with **round(pool × heads ÷ count)** of the pool (the same formula in SQL and in `poolShare`), saleable by default or in quarantine when the tenant turns on `bred_quarantine`. Tracked listings get one animal per head, with the pair's tagged sire and dam as parents. The journal moves the value from 1230 to 1220. Releases may be partial; the rest stays in the nursery.
- **Closing:** a fry batch closes by itself when nothing is left (no eggs hatched, or everything released or lost), or by hand with a reason: heads still there are written off as losses, and the value left in the pool is booked as **5050 Breeding losses** (`breeding_loss`).
- **Performance:** hatch rate (hatched ÷ eggs, egg layers only), survival ((released + still alive) ÷ hatched), cost in, released value, cost per released head, and from sales of released offspring: heads sold, revenue before VAT, cost of sales and gross profit. Computed on request per pair, per fry batch and in the period report (`GET /breeding/report`).
- **Permissions and plan:** `breeding.read`, `breeding.manage`, `breeding.costs`, `breeding.release`; the `breeding` plan feature (Business and Enterprise). Every write checks both in the API and again in RLS and the ledger functions.

**Why:** parents are real stock with a real value, so they stay in the livestock ledger, but they must never reach the till. Eggs and fry are not countable, sellable stock: their numbers are estimates that change daily, so treating them as livestock batches would fill the ledger with noise and make them look saleable. A separate pool keeps their cost visible (spec §3.6 breeding cost analysis) until the offspring become stock, and gives released animals an honest unit cost for margins.

**Consequences:** a spawn cannot be voided (a mistaken one is closed with a reason, which books its pool as a breeding loss). A fry batch is in one tank at a time; splitting one across tanks means releasing or recording separate spawns. Feedings are not tied to tank feeding schedules. Report revenue does not deduct returns of offspring.

## ADR-032: AI foundation: one gateway, monthly credits, an insert-only request log, proposals confirmed through the owning module

**Status:** Accepted (Milestone 8a; owner decisions 2026-12-05 for D-7: Anthropic Claude through the official SDK, default model `claude-opus-5-5`, chosen per feature in the control plane; Voyage AI for embeddings; monthly AI credits per plan, one credit = US$0.01 of provider cost, add-on credits as a control-plane override; Milestone 8 split into 8a foundation and 8b identification)

- **Gateway:** `packages/ai-sdk` is the only way ABOS code reaches a model. `AnthropicProvider` calls the Messages API with a JSON schema output format (from the feature's Zod schema), validates the answer with the same schema, and reports `ai_refused`, `ai_output_invalid` or `ai_provider_error` with the usage that was still billed. `VoyageProvider` embeds in batches of 128 at 1024 dimensions. Every model has a price in `MODEL_PRICES`; cost is integer micro-dollars, rounded up. With no key, the gateway answers `provider_not_configured`.
- **Running a feature:** `AiRunner.clearIn` checks, in one tenant transaction, the provider, the platform switch for the feature, the business's own switch, the plan feature and the month's credits, and picks the model. The model call runs **outside** any database transaction; `recordIn` then writes the request in a second one. Requests already running when the cap is reached may take the month slightly over it (a soft cap).
- **Credits:** the `ai_credits` plan limit (Starter 0, Professional 2,000, Business 10,000, Enterprise 50,000; control-plane plans start at 0) against this calendar month's cost in the business's time zone (`app_ai_spent`, `app_usage`). A support person's or the worker's spending is counted the same way. Add-on credits are a tenant limit override.
- **The request log:** `ai_requests` (insert-only: no update or delete) records feature, provider, model, status, tokens, images, cost, latency, error, prompt version and subject. Members see their own requests; `ai.usage.read` sees all. `ai_feedback` (insert-only, one rating per person per request) holds helpful / not helpful with a comment.
- **Proposals (ADR-010):** a feature stores what it suggests as an `ai_proposals` row (`AP-`), whose payload must pass the owning action's own request schema. Confirming (`POST /ai/proposals/:id/confirm`, optionally with a corrected payload) checks that action's permission and plan feature, then calls the owning module's service (`PurchaseOrdersService.createIn` for `purchase_order.draft`) in the same transaction, with its own audit and events. A trigger allows only one decision, from pending, by the person deciding. Pending proposals expire after 14 days (computed on read). The `ai` module may import only the modules whose actions it confirms; no business module imports `ai` (dependency-cruiser).
- **Knowledge documents and retrieval:** `knowledge_documents` are a business's own documents (`ai.documents` plan feature, `knowledge.documents.*`) or global documents written from each published species version (facts with their sources, and a line naming the facts nobody has published). Text is split into `knowledge_chunks` of about 1,200 characters on paragraph boundaries, each with a generated `tsvector` and a `vector(1024)` embedding. The worker embeds pending chunks (`app_ai_pending_chunks` skips archived documents, the indexing switch, businesses with AI off, without the plan feature or without credits) and re-embeds when the model changes. Search fuses a words search and, when the business may spend credits on it, a meaning search by reciprocal rank (k = 60); without them it is words only and says why. RLS shows global chunks plus the caller's own.
- **Compatibility:** a pure rule engine in `packages/contracts` (`evaluateCompatibility`), shared by the API, the web app and later the mobile app. Pair checks: water type, temperature, pH, hardness, salinity, temperament, predation (size ratio and diet), reef safety, plants. Per subject: tank water, tank size, group size. Verdict: any conflict → `not_recommended`; else any unknown → `insufficient_information`; else any caution → `conditionally_compatible`; else `compatible`. Thresholds are in `COMPATIBILITY_RULES`. The result cites the sources of exactly the facts its checks read. No model is called and no credits are used; 8b adds wording by a model that cannot change the verdict.
- **Evaluation:** labelled suites in `evals/` with a pass threshold, run in `pnpm test` and by `pnpm ai:evaluate` (`--record` stores the run in `ai_evaluations` for the control plane). 8a has the compatibility rules suite (21 cases on made-up fixture profiles, threshold 1.0).
- **Control plane:** `platform.ai.manage` (platform admins) sees provider status, switches each feature on or off and chooses its model and effort, sees this month's usage by business (UTC month), rebuilds the global index, and lists evaluation runs.

**Why:** every later AI feature needs the same guarantees: it is metered before it runs, logged after, switchable, and cannot change business data except through a person. Building them once, with a feature that already uses them (search embeddings) and the rule engine the consultant and identification will call, means 8b and Milestone 9 add prompts and evaluation sets, not plumbing. Keeping the model call outside the transaction avoids holding database locks for seconds; the cost of that is the soft cap.

**Consequences:** the cap can be exceeded by the requests in flight at the moment it is reached. Embedding model consistency is global (one model in the environment), not per feature. Only plain text documents are supported (no PDF or Word extraction yet). The compatibility thresholds are rules of thumb and need review by knowledge staff before customers rely on them. Platform totals use the UTC month while each business is metered in its own time zone.

## ADR-033: AI identification and worded explanations: the model looks and words, shared rules decide what people see

**Status:** Accepted (Milestone 8b; owner decisions 2026-12-05: up to four photos and no video; photos kept 90 days, attached to a batch only on request; species nobody has published shown, marked "no published knowledge"; a recorded evaluation tier in `pnpm test` and a live tier run on request with licensed photos)

- **Photos:** `POST /identification-photos` takes one JPEG, PNG or WebP (at most 10 MB) as the body, checks the type from the bytes, and re-encodes it with sharp: turned upright, scaled to fit 1568 px, JPEG, **no metadata** (location, camera, owner). Photos smaller than 200 px on a side are refused. Only the re-encoded photo is stored (`tenants/{id}/ai-photos/`) or sent to a model. `ai_photos` rows expire 24 hours after upload if never used, or 90 days after upload once used. Linking a photo to an identification is the only change the application role can make (a trigger sets the 90-day expiry and refuses a second link or a deleted or expired photo); rows are never deleted. The worker marks expired photos deleted (`app_ai_photos_claim`) and then removes the files, so a photo is never shown or sent after its time even if a file removal fails.
- **Identification:** `POST /species/identify` (`ai.identify`, plan feature `ai.identification`, the `identification` AI feature, a vision model) names one to four of the caller's own unused photos, with optional origin, tank or water type, and notes. It runs through `AiRunner` (switches, plan, credits, request log with the image count). The model answers with a fixed schema (`modelIdentification`): subject, image quality, up to five candidates with confidence, visible features and look-alikes, and limitations. `finalizeIdentification` in `packages/contracts` then decides what people see: duplicates merged, confidences scaled down when they add up to more than 1, candidates under 0.05 dropped, "likely" only for a top candidate of at least 0.75 that leads the next by 0.25 in photos that are not poor (otherwise "uncertain", with every candidate), no candidates when there is no aquatic life. Species facts come **only** from published knowledge matched by scientific name, with their version and citations; an unpublished species keeps the model's names and says it has no published knowledge. A published water type that differs from the tank's is a warning, not a change. Any model sentence about health, disease, medication or dosing is removed and replaced by a fixed note. The result is stored insert-only in `ai_identifications` with the prompt version; feedback uses the request log's `ai_feedback`. The spec's alias `POST /ai/fish-identification` is not built.
- **Batch photos:** `livestock_photos` is a batch's photograph history (spec §3.3). Photos are uploaded directly or copied from an identification photo (`POST /livestock/batches/:id/photos/from-identification`), so they stay after the identification's photos expire. `livestock.manage` adds and deletes; anyone in the business sees them.
- **Explanations:** `POST /livestock/compatibility/explain` runs the same rules as `/livestock/compatibility`, then asks a language model to word the result (`compatibility_explanation` AI feature). The model sees only the rules' verdict, the subjects and the numbered checks (C1, C2, …). `explanationProblems` refuses the answer (logged as `invalid_output`, billed, nothing shown) unless it repeats the verdict exactly, cites only real checks, covers every conflict (and every unknown when the verdict is `insufficient_information`), and says nothing about health or medication. The response returns the rules' result beside the wording; the verdict shown is always the rules'.
- **Where the code lives:** identification, explanations and batch photos are livestock features (`apps/api/src/livestock/`), because they need species knowledge, tanks and batches. dependency-cruiser lets `livestock` import `ai/runner.ts` only.
- **Evaluation:** `identification_recorded` (14 recorded model answers) and `compatibility_explanation_recorded` (11) run the same rules in `pnpm test` and `pnpm ai:evaluate`, threshold 1.0, on fixture names and profiles that are not knowledge. `identification_live` runs labelled photos from `evals/photos/` (each with a source and licence) against the real model with `pnpm ai:evaluate --live`: a case passes when an acceptable name is in the top three and the answer is not confidently wrong; the run reports top-1, top-3, confident errors, the Brier score of the top candidate and the cost, and fails below 20 cases. It starts with no photos.

**Why:** the spec asks for several candidates for look-alike species and forbids definitive diagnoses from photos; neither can be left to a prompt. Keeping every decision people rely on in pure, shared code means the recorded evaluation tests exactly what runs in production, and a change of model or prompt cannot quietly make the product more confident, invent care facts or start giving treatment advice. Copying photos into a batch rather than extending their retention keeps the 90-day rule simple to enforce.

**Consequences:** the model's accuracy is unmeasured until licensed photos are added to the live suite. The health-text filter is a word list: it can remove a harmless sentence that uses one of its words, and a reworded health claim could pass it (the prompt forbids them too). Matching knowledge by scientific name misses synonyms that are not the published name. HEIC photos from phones are not accepted (browsers usually convert them to JPEG on upload). Credits are charged for refused or invalid answers, as the provider bills them.

## ADR-034: Care and health assistants: private threads, numbered sources, and shared rules that remove what a model must not say

**Status:** Accepted (Milestone 9a; owner decisions 2026-12-05: Milestone 9 split into 9a care and health assistants and 9b aquarium consultant and business assistant; shop staff only, in web-admin, customers in Milestone 10; threads deleted 180 days after their last message, the request log keeping cost and tokens but not the text; the health assistant may propose a health observation that a person with `health.record` confirms, never a treatment, medication or dose)

- **Threads:** `ai_conversations` (care or health, optional tank, batch and, for care, species) and append-only `ai_messages` (a trigger refuses updates). RLS shows a thread **only to the person who started it**, with `ai.assist` and the `ai.assistants` plan feature; `ai.usage.read` sees the request log, not the text. A thread holds at most 40 messages; `expires_at` is set by a trigger to 180 days after the last message. Deleting (`DELETE /assistant/conversations/:id`) and the worker's purge go through SECURITY DEFINER functions that also expire the thread's photos, which the photo purge then removes.
- **Asking:** `POST /assistant/conversations` (first question) and `POST /assistant/conversations/:id/messages` (follow-up). The service checks the context in one transaction, embeds the question (logged as `knowledge_search`), then calls `AiRunner.run` with the `care_assistant` (language) or `health_assistant` (vision) AI feature. The answer, the question, the photo links, any proposal and the audit row (`ai.assistant_answered`) are written in one transaction after the call. The model sees the last six turns, the question and numbered sources inside delimiters, and is told that text inside them is data.
- **Sources:** K = knowledge passages (pinned species passages first for the context species, then words and meaning search fused by reciprocal rank; global documents always, the business's own documents only with `ai.documents`), R = the business's records the person may read (batch, tank, the tank's latest water readings against its effective ranges, and for health the last 30 days' observations, deaths and active treatments without details), P = photos (health only, up to four, re-encoded without metadata as in ADR-033), Q1 = the question. Every source a statement cites is returned with title, version, references and a link.
- **What people see is decided by pure code** in `packages/contracts/src/assistants.ts`:
  - `finalizeCareAnswer` drops any statement with no valid citation or citing only the question, and any text about medication, drugs, doses or cures (`MEDICATION_TEXT`, dose-specific so readings in mg/L stay).
  - `finalizeHealthAssessment` does the same and also drops definitive wording (`DEFINITIVE_TEXT`), requires water and environment statements to cite a water reading, turns a lone "more likely" into "possible", and raises escalation to at least the floor from the records (`escalationFloor`: deaths in the last 72 hours or a severe observation in 7 days → urgent; a moderate observation → expert). The model cannot lower it.
  - `observationProposal` turns the model's suggested observation into a `health_observation.record` proposal only when there is a batch with animals on hand, with deduplicated symptoms, no medication or definitive notes, and a count no higher than on hand.
- **Proposals:** `health_observation.record` names permission `health.record` and plan feature `health`; confirming calls `ObservationsService.recordIn` with the person's corrections. The proposal guard trigger checks the same permission.
- **Module:** `apps/api/src/assistants/` may import only the AI runner, proposals, knowledge retrieval and read helpers (`tankWaterView`); nothing imports it (dependency-cruiser).
- **Evaluation:** `care_assistant_recorded` (10 recorded answers) and `health_assistant_recorded` (14) run the same rules in `pnpm test` and `pnpm ai:evaluate`, threshold 1.0.

**Why:** the spec asks for answers with source attribution and a health assistant that escalates and never authorizes medication. Prompts alone cannot guarantee either, so every rule people rely on is shared code tested by recorded answers, as in ADR-033. Making threads private to their author keeps staff questions (which may mention customers) out of colleagues' sight, and keeping the log free of text lets usage be audited after the threads are gone.

**Consequences:** the medication and definitive filters are word lists: a harmless sentence can be removed and a reworded claim can pass (the prompt forbids it too). Possibilities in a health assessment come from the model's general knowledge and are only required to cite the evidence they rest on, not a knowledge passage for the condition. Meaning search only finds passages the worker has embedded. Each question costs two logged requests (search embedding and answer), and credits are charged for refused or invalid answers. No real model call has been evaluated yet.

## ADR-035: Aquarium consultant and business assistant: the model plans and words, ABOS prices, counts and checks every figure

**Status:** Accepted (Milestone 9b; owner decisions 2026-12-06: the consultant's shopping list can be printed, downloaded as CSV and loaded into a POS cart that the cashier reviews, and the AI writes nothing; it plans with the business's own species listings only, out-of-stock ones marked, not hidden; both assistants need the `ai.assistants` plan feature and each business tool also needs its own permission and plan features; "money after operating expenses" shows both the period's operating profit and cash, bank and e-wallet balances less supplier and expense bills due within 30 days)

- **Threads:** the 9a threads (ADR-034) gain the kinds `consultant` and `business`. A consultant thread may name a branch (its prices and stock; checked through `app_branch_visible`); consultant and business threads take no tank, batch, species or photos (a CHECK constraint and the request schema). Same privacy, 40-message limit, retention and audit row.
- **Consultant** (`aquarium_consultant` AI feature, language; permission `ai.assist`):
  - Sources: C = up to 60 catalog products ranked by words in the question plus equipment words, each with its branch price (or base price) and on-hand at the branch's warehouses; L = up to 40 species listings with saleable heads and their published species facts; K = six knowledge passages; Q1. Medication products are never offered.
  - The model returns lines that name a source and a quantity, with a section and a reason, plus cited setup and maintenance statements, the tank it assumes and a budget the person stated.
  - `finalizeConsultantPlan` (`packages/contracts/src/consultant.ts`) is pure code: it drops lines that name no real C or L source, merges duplicates, forces a listing into livestock (plants into plants), keeps medication out, and **computes every unit price, amount, section total, total, amount not in stock, stock status and budget difference itself**; the model's own figures are never shown.
  - When the plan has two or more kinds of livestock, or a tank, and the business has `livestock.basic`, the compatibility rules (ADR-033's `compatibility.ts`) run on the planned livestock and tank (`compatibilityIn` with a planned tank); the verdict comes from the rules, not the model.
  - The plan can be printed (`/ai/plan/:id/:messageId`), downloaded as CSV, or loaded into the till as a draft cart (browser session only, item references and quantities, no prices). The till looks every item up and prices it again, and the cashier reviews the cart. Nothing is written until a sale is completed as usual.
- **Business assistant** (`business_assistant` AI feature, language; permission `ai.assist`):
  - Six fixed, read-only tools in `apps/api/src/assistants/analytics.ts`: `species_profitability`, `batch_mortality`, `restock_candidates`, `supplier_prices`, `receivables_aging`, `cash_after_expenses`. Each names its permissions and plan features (`BUSINESS_TOOLS`), and the service offers only those for which `app_has_permission` and `app_has_feature` are true. The tools run in the caller's tenant transaction under RLS and see only the branches the person may see.
  - Two model calls: a planner (`business-plan-v1`) picks at most three tool calls with dates, a branch and a product filter; `validateToolCalls` drops unknown or disallowed tools, bad dates, ranges over three years and invisible branches. If nothing remains, the "cannot answer" message is saved without a second call. Otherwise the tools run (T1…) and the answerer (`business-v1`) words statements that cite them.
  - `finalizeBusinessAnswer` (`packages/contracts/src/business-assistant.ts`) drops statements without valid citations and **any statement with a number that does not appear in the results it cites** (whole numbers up to 12 excepted). The result tables are shown with each answer and link to the full report.
- **Module:** both live in `apps/api/src/assistants/`, which may import, besides ADR-034's list, the compatibility check in `livestock/compatibility.ts`.
- **Evaluation:** `consultant_recorded` (10 recorded plans) and `business_assistant_recorded` (11: plan validation and answers) in `pnpm test` and `pnpm ai:evaluate`, threshold 1.0.

**Why:** the spec asks for plans from the shop's actual catalog and prices and for business answers that link to their reports. A model that writes prices or figures can be wrong in ways people would act on, so the model only chooses items and tools and writes words; prices, totals, stock, compatibility and every figure people see come from code and queries that are tested.

**Consequences:** the consultant's summary, setup and maintenance statements are not checked for figures. Catalog ranking is by words, not meaning, so an item described differently from the question may not be offered. Supplier price comparison uses received unit costs without landed cost. Batch mortality is deaths over heads received in the period. Each business question costs up to two logged model calls. No real model call has been evaluated yet.

## ADR-036: Customer app: customer-owned aquariums, link codes and read-only share grants

**Status:** Accepted (Milestone 10a; owner decisions 2026-12-06: Milestone 10 split into 10a (accounts, owned aquariums, sharing, reminders, notifications, the Expo app) and 10b (AI in the app, purchase history and loyalty, the shop's web view of shared aquariums); customers use the same `users` table; a customer links to a shop with its code or QR and shares chosen aquariums read-only, revocably, every shop read logged for the customer, and linking to the shop's CRM record needs consent (10b); customer AI runs through a linked shop whose plan has the feature, on that shop's credits with a per-customer cap (10b), with no AI without a linked shop and the compatibility rules free)

Implements ADR-008.

- **Identity:** a customer is an ordinary account in `users` (same sign-in, verification and sessions). Native apps get the refresh token in the response body (`tokenDelivery: 'body'`) and keep it in the device's secure storage. Customer routes are under `/me/…` and run in `CustomerScope` (`withUser`, no tenant); linking a shop and sharing need a confirmed email.
- **Customer-owned data:** `customer_aquariums`, `customer_aquarium_equipment`, `customer_aquarium_inhabitants`, `customer_water_tests` and `customer_water_readings`, `customer_maintenance_logs`, `customer_reminders`, `user_notifications`, `push_devices`. They carry `owner_user_id` and no `tenant_id`; RLS gives the owner full access and nobody else any. Rows under an aquarium have a composite foreign key `(aquarium_id, owner_user_id)`, so a row can never sit under someone else's aquarium. Audit rows have no tenant.
- **Water ranges:** inhabitants may name a published species; the aquarium's ranges are the intersection of those species' published facts (`combineRanges`, now shared from contracts with tanks). Without published knowledge there is no range. No shop water profile applies to a home aquarium.
- **Linking:** a shop with the `customer_aquariums` plan feature and `customer_app.manage` creates a link code (8 characters without look-alikes, shown as XXXX-XXXX and as a QR code of `abos-customer://link-shop?code=…`). The customer looks it up (the shop's name only, through `app_shop_by_link_code`), then links: `customer_shop_links`, one active link per customer and shop. Either side can end a link (active → ended only); ending it revokes its shares, and a shop ending it notifies the customer.
- **Sharing:** `aquarium_share_grants`, made only by the aquarium's owner on their own active link, revoked only by the owner (active → revoked). A shop reads a shared aquarium through `GET /customer-app/aquariums/:id` with `customer_aquariums.read`. The SECURITY DEFINER function `app_aquarium_shared` checks an active grant on an active link, the permission and the plan feature, and a real membership of the shop. Every read inserts an `aquarium_share_reads` row (insert-only) and an audit row; the customer sees them as the access log. Shops never write customer rows.
- **Support access:** platform support's read-only access to a tenant (ADR-020) does not include `customer_aquariums.read` (`app_my_permissions` leaves it out), and the read helpers require a real membership: customers shared with the shop, not with ABOS.
- **Reminders:** a schedule is every N days from a start date, at up to six local times, in the device's IANA time zone. `nextReminderDue` (contracts) is pure code shared by the API and the worker, correct across daylight-saving changes. The worker fires due reminders through `app_customer_reminders_due` and `app_customer_reminder_fire` (refused to any caller with a user context): it writes a `user_notifications` row and moves `next_due_at`. Marking a maintenance reminder done logs the task on the aquarium.
- **Notifications and push:** the in-app inbox always receives them. Push goes through Expo's push service when `PUSH_PROVIDER=expo` (optional `EXPO_ACCESS_TOKEN`); devices register an Expo push token, and tokens Expo reports as unregistered are disabled. Without a provider the API says `pushConfigured: false` and nothing is faked. Notifications are deleted after 90 days.
- **Customer app:** `apps/mobile-customer`, Expo SDK 58 with expo-router: sign-in and registration, aquariums (equipment, livestock and plants with species search, water tests, maintenance), sharing, linking (typed code, QR scan, app link), reminders, inbox, account. It imports only `@abos/contracts`.
- **Web-admin:** Settings → Customer app shows the link code and QR, replaces the code, lists linked customers with what they share, and ends a link. The shop's view of a shared aquarium comes in 10b; its API is built.
- **Module:** `apps/api/src/customer-app/` may import only common code and the species search; nothing imports it (dependency-cruiser).

**Why:** the spec's customer app (§11) needs data the customer owns even though they buy from several shops, and a shop that helps them needs to see the aquarium. Keeping the customer's rows out of every tenant and reading them only through a definer function with an access log makes the share the only path, checked by the database and visible to the customer.

**Consequences:**

- A shop sees only the aquariums shared with it, not the customer's other shops.
- A code that leaks lets anyone with an account link to the shop, which shares nothing by itself; the shop can replace the code and end links.
- Reminders fire within the worker's interval (one minute by default).
- Push needs an EAS project id in the app build and the provider set on the server.
- The app has no offline capture, no date pickers (typed dates and times) and no two-step sign-in. Accounts that use MFA are sent to the web.
- There is no account deletion yet.

## ADR-037: Customer AI and history: AI on a linked shop's credits, CRM links by consent, member codes

**Status:** Accepted (Milestone 10b; owner decisions 2026-12-06: the shop proposes the CRM link and the customer approves or declines it in the app, either side can end it; once linked the app shows every past sale of that record, hidden again when the link ends; loyalty in the app is balance, history and a member QR the cashier scans; customer AI is off until the shop turns it on with a per-customer monthly cap, suggested 50 credits, and the customer picks the shop per question)

Builds on ADR-008, ADR-032, ADR-033, ADR-034 and ADR-036.

- **CRM link:** `customer_crm_links` ties a customer's shop link to one record in the shop's `customers` (proposed → linked or declined; proposed → withdrawn; linked → ended; one open link per shop link and per record). Nobody writes the table directly: `app_crm_link_propose` (needs `customer_app.manage` and `customers.read`; notifies the customer), `app_crm_link_decide` (only the customer it was proposed to), `app_crm_link_end` (the customer, or a member with `customer_app.manage`). Ending the shop link closes its CRM link.
- **Member code:** accepting a link gives it a member code, `M` and 12 characters from the link-code alphabet (`memberCode`, shown as M-XXXX-XXXX-XXXX). The app shows it as a QR that holds the code; the till's customer search recognises a code (`isMemberCode`) and finds the record with `app_customer_by_member_code`, inside the current shop only. The customer can replace the code. Ending the link clears it.
- **History and loyalty:** the customer reads a linked record only through definer functions that check the caller's own linked CRM link: `app_my_purchases` (pages of sales), `app_my_purchase` (a receipt with lines, payments and returns), `app_my_loyalty` (balance, value, points expiring within 30 days, history) and `app_crm_record_label` (code and name). They return no notes, credit limits or other staff fields. Policies on the shop's tables are unchanged, so a customer never reads `customers` or `sales` directly.
- **Customer AI:** identification, the care assistant and the worded compatibility explanation. The rule-based compatibility check on a home aquarium is free and needs no shop. `CustomerAiRunner` (`customer-app/ai-runner.ts`) clears a call through the platform's switches and the gateway from `ai/runner`, then `app_customer_ai_access`: an active link of the caller's own, the shop's `ai_enabled`, its plan feature, its monthly `ai_credits`, and the customer's monthly cap at that shop (`customer_ai_off`, `customer_ai_cap_reached`). The model call runs outside any transaction; `app_customer_ai_record` logs it in the shop's `ai_requests` with `channel = 'customer_app'` and the customer as user, so it counts against the shop's credits and appears in its usage.
- **What the model sees:** published species knowledge and the customer's own aquarium records, never the shop's business data or documents. The customer care assistant retrieves global knowledge by words only (no embeddings call). The same pure rules decide what people see as in the shop (`finalizeIdentification`, `finalizeCareAnswer`, `explanationProblems`): cited statements, no medication, doses or definitive diagnosis. There is no health assistant for customers.
- **Customer AI data:** `customer_ai_photos` (re-encoded without metadata, stored under `users/<owner>/ai-photos/`, 24 h unused and 90 days used, deleted by the worker's existing photo purge), `customer_identifications`, `customer_ai_conversations` and `customer_ai_messages` (expire 180 days after the last message, purged by the worker's existing thread purge). They are owned by the customer with owner-only RLS; the shop whose credits paid for a result is recorded but cannot read it.
- **Shop side:** Settings → Customer app turns customer AI on and sets the cap (`PATCH /customer-app/settings`), proposes and ends CRM links, and opens shared aquariums in a web view.
- **Module:** `customer-app` may now also import `ai/runner` (the gateway token and switches), `knowledge/documents` (retrieval), and `livestock/identification` and `livestock/compatibility` (prompts and wording helpers). It still reads no business data through them.

**Why:** the customer owns the app data but the shop pays for the model and owns the sales records. Putting the billing check and the history reads in definer functions keyed by the customer's own links keeps both sides' rows out of the other's reach, and the customer's consent is a row the database checks, not a client flag.

**Consequences:**

- A customer with no linked shop that has AI turned on gets only the free compatibility rules.
- A shop sees its customers' AI use as credits and request rows, not their questions or photos.
- Purchase history covers the linked record only; sales made without a customer, or on another record, do not appear.
- Ending the link hides the history again; nothing is copied to the customer.

## ADR-038: Aquarium services: quotations, jobs, offline technician work, and bills charged at the till

**Status:** Accepted (Milestone 11a; owner decisions 2026-12-06: Milestone 11 split into 11a services and 11b commerce; services are the `services` plan feature in Professional and up; technicians work in a new Expo staff app that records work offline and syncs, with conflicts flagged; a finished job or a contract period is billed through the till)

Implements spec §3.9 and the services tables of §7.

- **Plan and permissions:** plan feature `services` (Professional, Business, Enterprise). `services.read` (see requests, quotations, jobs, reports, contracts), `services.manage` (service aquariums, requests, quotations, scheduling, assignment, contracts, bills, sync issues), `services.perform` (a technician's own assigned jobs). Technicians get read and perform; admins and branch managers all three. Charging a bill at the till is `pos.sell`.
- **Service aquariums:** a client's aquarium is shop data (`service_aquariums`): a CRM customer, one of its `customer_addresses`, name, water type, volume, an optional published water profile for reference ranges, and optionally the customer's own app aquarium when the customer has shared it with the shop (read through ADR-036's grant, never copied). Shop tanks (`tanks`) stay store-side.
- **Requests:** `service_requests` from staff, or from a customer in the app on a shop link whose CRM link is active (ADR-037), so the request always names a CRM customer. Kinds: installation, tank cleaning, water change, equipment installation, equipment repair, aquascaping, relocation, maintenance, other. Status follows the work: open → quoted → approved → scheduled → completed, or declined or cancelled.
- **Quotations:** `service_quotations` with lines (`service_quotation_lines`): a catalog variant (service or product), description, quantity and agreed unit price (VAT-inclusive, like shelf prices; defaults to the shelf price). Draft lines are editable; a sent quotation is fixed. One sent quotation per request at a time. The customer approves or declines in the app (when CRM-linked), or staff records the customer's approval with the method (in person, phone, written) and a note. A quotation past its valid-until date cannot be approved.
- **Jobs:** `service_jobs` (one appointment): customer, address, service aquarium, branch, stock location for materials (normally a `van` warehouse), scheduled start and duration, technicians (`service_job_technicians`, one lead), and where its bill comes from (an approved quotation, a contract, or materials only). Status scheduled → in progress → completed, or cancelled.
- **Work record:** start and finish times, a summary, tasks done (the maintenance task list), water readings judged against the profile's ranges (`service_job_readings`; no profile, no reference), photos (`service_job_photos`, re-encoded without metadata, kept with the job), and materials used (`service_job_materials`). Materials leave stock through the inventory ledger as `service_use` movements with source `service_job` (permission `services.perform`, feature `services`), costed at the time and journalled to cost of sales. Each material is billable or not.
- **Offline technician work:** the staff app downloads the technician's assigned jobs for the coming days and records work offline. `POST /technician/sync` takes one record per job with a client UUID (idempotent; a repeat answers `duplicate`). Photos upload separately with their own client UUID. A record is applied if the job is still the technician's and not cancelled or already completed; otherwise it is kept as a `service_sync_issues` row (`job_changed`) for a manager to apply or discard. A material the stock location cannot cover is recorded with a `stock_shortfall` issue, taken from stock when a manager resolves it (as the POS reconciliation queue does, ADR-023). Readings and photos are never lost to a conflict.
- **Service report:** completing a job writes `service_reports` (numbered, a frozen snapshot of the work, readings, photos and materials). A CRM-linked customer gets it in the app with a notification; the shop can print it.
- **Bills through the till:** completing a job makes a `service_bills` row with lines (the approved quotation's lines, or the contract's visit lines, plus billable materials at their shelf price), waiting at the job's branch. Managers can adjust an open bill. At the till a bill is loaded into the cart: its lines are sale lines carrying `service_bill_line_id`, priced by the shared POS pricing with the bill's unit price as the base (no promotions or price lists; a manual discount still needs `pos.discount`), and they move no stock (materials left stock at the job). The sale must carry every line of the bill and the bill's customer; recording it marks the bill charged in the same transaction, and voiding the sale reopens it. BIR invoice, VAT, payments (credit-account payment still needs the `wholesale` feature) and journals are the POS's. Offline tills do not charge bills.
- **Contracts:** `service_contracts` for recurring maintenance: customer, service aquarium, branch, stock location, visit interval in days, visit time, default technician, visit lines, and billing per visit or a fixed monthly fee (a service catalog item). The worker creates jobs 14 days ahead and the monthly fee bill at the start of each month, through definer functions that refuse user contexts; contracts can be paused and ended.
- **Customer app:** CRM-linked customers request services, see and decide on quotations, and read their service reports for that shop, through definer functions keyed by their own CRM link.
- **Staff app:** `apps/mobile-staff` (Expo), technician jobs only for now: sign-in with MFA, choosing the shop, today's and upcoming jobs, the work record offline, and sync.
- **Module:** `apps/api/src/services/` uses the inventory ledger, finance posting, tanks' water profiles and the CRM; the POS uses only its bill lookup (`services/bills.ts`).

**Why:** the spec's workflow ends with an invoice, and in the Philippines invoices come from registered tills (ADR-022), so billing through the till keeps one invoice series, one VAT computation and one set of journals. Technicians work where signal is poor, so their records must survive being offline, and conflicts must go to a person rather than be overwritten.

**Consequences:**

- A job's bill is paid in one sale; partial payment uses the till's credit account (with the wholesale feature).
- Materials are costed when used, not when billed, so a job's cost shows in the month the work was done.
- A conflict leaves the job unchanged until a manager acts; the technician's record is kept.

## ADR-039: Commerce: a storefront per shop, PayMongo on the shop's own account, orders handed over at the till

**Status:** Accepted (Milestone 11b; owner decisions 2026-12-06: D-3 is PayMongo hosted Checkout and webhooks behind the gateway interface; each shop connects its own PayMongo account and ABOS never holds customer funds; live animals online only for pickup or the shop's own delivery zones, never by courier; only saleable batches are listed and a zone can block a species; Milestone 11 commerce split into 11b storefront and orders, 11c wholesale and app ordering)

Implements spec §3.10 and the e-commerce tables of §7, without wholesale ordering and app ordering (Milestone 11c).

- **Plan and permissions:** plan feature `ecommerce` (Business and Enterprise). `storefront.manage` (what is published, branches, delivery zones, the PayMongo account), `orders.read` (orders with the buyer's contact and address), `orders.manage` (prepare, cancel, refund, tracking notes). Handing an order over at the till is `pos.sell`. Platform support can read orders.
- **Storefront:** `storefront_settings` (one per tenant: the public slug, enabled, name and blurb, pickup and checkout hold times, the gateway, its keys encrypted with AES-GCM under `GATEWAY_ENCRYPTION_KEY`, the webhook id and secret), `storefront_branches` (which branches sell online, for pickup, delivery or courier), `storefront_items` (a product or a species listing published online, with an online name and description). Nothing is published by default. A listing sold one named animal at a time (`individual_tracking`) cannot be published.
- **Public catalog:** `/store/:slug` routes without sign-in read through definer functions (`app_store_info`, `app_store_catalog`, `app_store_item`) that return only published items of an enabled store at its online branches, with the branch price and what is available: on hand less what open orders hold (`app_order_reserved`). Livestock shows saleable heads only (`app_listing_saleable`: never quarantine, on hold, sick or broodstock) and how many are not yet for sale.
- **Delivery zones:** `delivery_zones` per branch: method `delivery` (the shop's riders) or `courier`, postal codes and ranges (none means everywhere), a fee, an optional free-over amount, whether live animals are allowed, and listings blocked in that zone (legal or welfare reasons). A courier zone can never allow live animals (a CHECK and the request schema).
- **Cart and quote:** the cart lives in the buyer's browser and is never trusted. `POST /store/:slug/quote` prices it at the branch price (no tiers or promotions online), checks stock, zone and fulfilment, and returns the problems per line (`livestock_pickup_only`, `livestock_not_by_courier`, `zone_blocked`, out of stock and others).
- **Orders:** `orders` (`ORD-`; branch and warehouse, buyer, fulfilment, address, zone, payment mode, totals, hold time, status), `order_items` (exactly one of a variant or a listing; quantity and the unit price at the time), `order_payments` (one per checkout session), `order_events` (insert-only history and tracking notes). Placing an order needs a signed-in buyer with a verified email and a client UUID (a repeat answers the same order); `app_order_checkout` re-runs every check in one transaction. Delivery and courier orders must be paid online; pickup may be paid online or at pickup. Status: awaiting_payment → placed → preparing → ready → completed (picked up) or dispatched → delivered; cancelled and expired end it. Staff moves follow `canMoveOrder`; paid, placed and expired are the system's.
- **Stock:** an order writes no ledger. Open orders (awaiting payment to ready) hold their stock: the storefront and new orders subtract it. Stock leaves only at the till.
- **Payments:** `packages/payments` holds the `PaymentGateway` interface and the PayMongo client (Checkout Sessions, refunds, webhooks; `provider_not_configured` without a key). Connecting checks the shop's secret key with PayMongo and registers a webhook to `PUBLIC_API_URL/webhooks/paymongo/:tenantId`. The webhook is verified with the shop's secret (HMAC-SHA256 over the timestamp and raw body), but its content is never trusted: the API reads the checkout again with the shop's key and records what PayMongo says (`app_order_payment_result`). A payment arriving after the order expired or was cancelled is marked `refund_due` for staff to refund. The buyer can also press "I have paid", and the worker checks open checkouts before expiring an order, so a lost webhook loses nothing.
- **Handover at the till:** the till lists the branch's open orders (`GET /pos/orders`) and loads one into the cart. Its lines carry `orderItemId`, are priced at the order's unit price, and must match the order exactly (warehouse, customer, item, quantity, no discounts; else `order_mismatch`). What the buyer paid online is a new `online` tender that must equal exactly what the order paid; it posts to 1105 "Online payments receivable" (`online_receivables`). Livestock still leaves FIFO from saleable batches. Recording the sale calls `app_order_handover` in the same transaction: pickup → completed, delivery and courier → dispatched. Voiding the sale reopens the order. So the BIR invoice, VAT, stock movements and journals are all the POS's, as with service bills (ADR-038). Offline tills cannot hand over orders.
- **Cancel and refund:** the buyer can cancel before preparation; staff can cancel any open order. A paid online payment is refunded in full through PayMongo with the shop's key. Partial refunds happen only after handover, as till returns.
- **Worker:** expires unpaid orders past their hold (after checking their checkouts with PayMongo) and pickup orders not collected in time, and emails the buyer when an order is received, ready, dispatched, cancelled or expired.
- **Apps:** `apps/web-storefront` (Next.js, port 3220): the shop's catalog, item pages, cart, checkout through PayMongo, the buyer's orders and tracking. Web-admin: Settings → Online store, `/orders` with detail, moves, cancel, refund and tracking notes, and the till's **Online order** button.
- **Module:** `apps/api/src/commerce/` writes no ledger and imports none of pos, inventory, livestock, finance, procurement, services, ai, assistants, customer-app or platform; the POS imports only `commerce/till.ts` (dependency-cruiser rules).

**Why:** money goes straight from the buyer to the shop's PayMongo account, so ABOS is never a payment facilitator and holds no funds. Handing over at the registered till keeps one invoice series, one VAT computation and one set of stock movements and journals, and puts a person between an online order and live animals leaving the shop.

**Consequences:**

- Walk-in sales at the till do not see what open orders hold; staff must not sell held stock.
- Gateway fees and PayMongo payouts to the bank are booked by a manual journal (1105 to the bank, fees to an expense).
- An order is handed over in one sale; one sale carries at most one order.
- Returns of online sales refund through the till's recorded methods; the `online` part is settled with the buyer outside ABOS or through PayMongo by hand.
- Individually tracked animals are sold in the shop only.

## ADR-040: Wholesale ordering online and ordering from the customer app

**Status:** Accepted (Milestone 11c; owner decisions 2026-12-06: the shop invites a buyer by email from a wholesale customer's record, and several buyers per business are allowed; wholesale orders wait for the shop to confirm, which may lower quantities; buyers with approved credit may order on account, checked at confirmation and charged at the till, others pay online or at pickup as retail does; the customer app gets native shop screens for linked shops with an online store, with PayMongo in the in-app browser and a deep link back)

Completes spec §3.10 (wholesale orders and app ordering) on top of ADR-039.

- **Buyers:** `wholesale_buyers` (tenant, the wholesale customer, the invited email, the person who accepted, status invited → active, or declined, revoked; an invitation expires after `BUYER_INVITE_DAYS` = 14). Permission `wholesale_buyers.manage` (admin template); plan features `wholesale` and `ecommerce`. One open invitation per customer and email; a person is the active buyer of at most one business per shop. Staff can only re-send an invitation or remove a buyer (`app_guard_wholesale_buyer`); removing clears the token. The invitation email carries a token re-derived by the worker from the buyer id and expiry (purpose `buyer_invitation`), never stored in the outbox; only its hash is in the table.
- **Accepting:** the storefront's `/invite/:token` shows the shop, business and email to anyone with the link (`app_buyer_invitation`, rate-limited). Accepting needs a signed-in account whose verified email is the invited one (`app_buyer_invitation_decide`). Not a CRM link: a buyer sees the business's prices and credit, never its purchase history.
- **Prices:** a signed-in buyer browses with `wholesale=true`. `app_store_catalog` adds `wholesaleFrom` and `app_store_item` the price-list tiers per variant; quotes price each line at the highest tier the quantity reaches, else the branch price (`wholesaleUnitPrice`, the same rule as the till). Anyone else asking for wholesale prices gets `wholesale_unavailable`. Livestock has no price list and sells at the listing price. Only items published online can be ordered.
- **Orders:** a wholesale order is placed for the business (`customer_id` the wholesale customer, `wholesale_buyer_id` the buyer) as `submitted` and holds its stock for the pickup hold time. Staff confirm it (`POST /orders/:id/confirm`, `orders.manage`, idempotent) with quantities at most what was ordered (`confirmableQuantities`; 0 drops a line; `order_items.ordered_quantity` keeps what was asked). Unit prices stay those quoted. `app_order_confirm` recomputes the fee and totals and moves the order to `awaiting_payment` (online; the buyer then pays) or `placed`. The buyer or staff may cancel a submitted order; the worker expires one not confirmed in time.
- **On account:** payment mode `account` is open only to a buyer of a business with credit. The credit left is the limit less the balance owed and what open account orders hold (`app_order_credit_available`, `creditAvailable`); it is checked when the order is placed and again at confirmation (`credit_unavailable`). At the till the order's whole total must be one `account` payment (else `order_mismatch`), so it lands on the customer's account and statements like any charge (ADR-019's credit rules apply). Voiding the sale reopens the order unpaid.
- **Customer app:** `GET /me/stores` lists the person's linked shops that sell online and whether they buy for a business there. The app's Shops tab opens native catalog, item, cart and checkout screens and an orders list; orders are placed with `channel: 'app'`. Paying opens PayMongo with `expo-web-browser`'s auth session; PayMongo returns to the storefront's `/app-return/:orderId`, which hands over to `abos-customer://shop-order/:id`, and the app then asks the API to read the checkout (the return itself proves nothing). Carts live in memory while the app runs.
- **Push for orders:** order, quotation, report and link notifications now reach the person's devices: the worker claims unpushed non-reminder notifications from the last day (`app_notifications_push_claim`, once each) and sends them through Expo when `PUSH_PROVIDER=expo`. A tap opens the order.
- **Emails:** the buyer is emailed when a wholesale order is sent, when it is confirmed (with the total, and the pay link when paying online) and when it is ready, saying when it goes on the account.
- **Staff screens:** a customer's **Online buyers** tab (invite, send again, remove); orders list filter and badge for wholesale; the order page's **Confirm the order** card with quantity editing; the till loads an order on account with its customer and a locked account payment.
- **Slugs:** `sign-in`, `sign-up`, `invite`, `app-return` and `api` are reserved and cannot be a business slug, because the storefront serves them at its root.

**Why:** a business buys through several staff, so access is per person and removable without touching the customer record. Confirming first matches how wholesale works (the shop decides what it can supply), and charging the account at the till keeps the invoice, VAT, stock and journals in the POS as for every other order.

**Consequences:**

- A price list must exist for buyers to see trade prices; otherwise they pay the branch price.
- The confirmed price per unit is the one quoted, even when lowering the quantity takes it below a tier.
- An order on account is charged in full at handover; part payments go through the till as usual.
- The app's cart is lost when the app closes; the deep link back from PayMongo needs a development or store build (Expo Go may not register the scheme).

## ADR-041: IoT sensing: EMQX with logins checked by the device gateway, confirmed alerts only

**Status:** Accepted (Milestone 12a; owner decisions 2026-12-06: D-6 EMQX; devices sign in with a username and secret now, client certificates later; Milestone 12 split into 12a sensing and 12b control; devices belong to the shop and sit on its tanks, under a new `iot` plan feature in Business and Enterprise with a device limit)

Builds the sensing half of [iot-and-hardware.md](iot-and-hardware.md) §1 (spec §§9, 12, 17).

- **Devices:** `devices` (name, kind, transport `mqtt` or `http`, status active → disabled ↔ active → retired, which is final; `stale_after_minutes`; the reported online state, firmware and last status; the last refused reading). Permissions `iot.read`, `iot.manage` (register, edit, place, credentials, equipment limits, settings), `iot.calibrate`, `iot.alerts.manage`; plan feature `iot` and limit `devices` (Business 25, Enterprise unlimited), counted by `app_usage` and enforced by the `devices_limit` trigger (ADR-019).
- **Credentials:** one active secret per device in `device_credentials`, stored as `hashToken` (sha256 of 24 random bytes); the application role cannot read the hash column. Issuing a new secret revokes the old one; the secret is returned once. Retiring a device takes it off its tank and revokes its credential.
- **Broker:** EMQX 5 asks the gateway over HTTP for every login (`/mqtt/auth`) and every publish or subscribe (`/mqtt/authz`), sending a shared secret header; anything unanswered is denied (`no_match = deny`). A device signs in with its id as both username and client id and may publish only to `abos/{tenant}/devices/{id}/telemetry` and `/status` and subscribe only to its own `/commands` (used from 12b). The gateway's own login is the only superuser.
- **Device gateway** (`apps/device-gateway`): the hook server plus an MQTT v5 client on a shared subscription (`$share/<group>/…`), so several gateways can split the load. It checks that the topic's tenant is the device's (`app_device_access`), refuses messages over 64 KB, and stores readings through the same function as HTTP. HTTP ingest is `POST /devices/:id/telemetry` with Basic authentication (device id and secret), rate-limited.
- **Validation** is pure code in `packages/contracts/src/iot.ts` (`normalizeTelemetry`): known metrics only (the eleven water parameters, water level, flow, pump power, leak), accepted units converted to one canonical unit (the water-test scale for water metrics), values outside physical possibility, clocks more than 120 s ahead, readings older than 72 h and repeats refused with a reason. Refused readings are sensor faults, never alerts; the last one shows on the device.
- **Storage:** `app_device_ingest` (definer, refuses user contexts) applies the current calibration offset, files each reading under the tank the device was on at the time it was measured (`device_assignments`), judges it against the tank's range, and writes `device_telemetry` (partitioned by month, RLS per partition), plus hourly (UTC) and daily (branch-local date) rollups in the same transaction. The worker creates partitions three months ahead and drops raw partitions after `TELEMETRY_RAW_DAYS` (90) and hourly rollups after `TELEMETRY_HOURLY_DAYS` (730); daily rollups are kept.
- **Ranges:** water metrics use the tank's range as for water tests (species ∩ the tank's published water profile, or its override; ADR-030), in SQL `app_tank_water_range` matching the API's `tankRanges`. Water level, flow and pump power use per-tank `tank_sensor_limits`. Without either there is no reference and no alert.
- **Calibration:** insert-only `device_calibrations` (reference and measured value, offset, optional due date). A reading is verified when its metric has a calibration not past due; alerts from unverified sensors say so.
- **Alerts:** an alert opens only on a fresh reading (under an hour old, the sensor's newest) that is out of range and confirmed by `confirm_readings` consecutive readings from the sensor (default 3), by another sensor on the tank also out of range within `second_sensor_minutes` (15), or by a person's water test also out of range within `manual_test_minutes` (120); settings per tenant in `iot_settings`. Leaks follow the same rule. At most one active alert per tank, metric and kind. When readings return in range the alert is marked cleared, but a person with `iot.alerts.manage` resolves it with a note of what was done. The worker opens a `no_data` alert when a placed, active device has sent nothing for its interval (`app_iot_freshness`, every minute), cleared when data resumes. Each opened alert writes an audit row and one `device_alert.opened` outbox event per recipient (owners, and members with `iot.alerts.manage` who see the branch); the worker emails them.
- **Screens:** web-admin Devices (list, register, device page with latest readings, chart, placement history, connection details, credential, calibration), Alerts (list, acknowledge, resolve), Settings (confirmation), and a Sensors card on each tank page with equipment limits. `apps/device-gateway` also has a development simulator that signs in with a real credential.

**Why:** EMQX does MQTT well, and letting the gateway answer its login and topic checks keeps device identity in ABOS's own database with RLS, audit and plan limits instead of a second user store. Requiring confirmation and freshness before an alert follows the rule that one unverified reading never raises an alarm.

**Consequences:**

- The gateway must be running for any device to connect; EMQX denies everything when it cannot reach it.
- Development uses plain MQTT on 127.0.0.1:57883; production needs TLS on the broker and `MQTT_PUBLIC_URL` set to the address devices use.
- A reading that arrives more than an hour late is stored and charted but never opens or confirms an alert.
- Every plan must state its `devices` limit; the trial plan may set it to 0.
- Customer-owned devices, client certificates and equipment control are not part of 12a.

## ADR-042: IoT control: commands within per-output limits, acknowledged, with schedules run on the device

**Status:** Accepted (Milestone 12b; owner decisions 2026-12-06, D-12: lights, feeders and pumps first, heaters monitored only; the one automatic action is a confirmed leak switching the tank's pumps off; schedules are sent as versioned configuration and run on the device; firmware versions are tracked and compared with an approved version, with no over-the-air updates)

Builds the control half of [iot-and-hardware.md](iot-and-hardware.md) §1 (spec §§3.13, 12, 13, 17).

- **Outputs:** `device_outputs` (light, feeder or pump; the device's own `key`; status active → removed, final). Each carries its safety limits inside hard limits that are also CHECK constraints (`HARD_LIMITS` in `packages/contracts/src/iot-control.ts`): a light's highest brightness (1–100 %), a feeder's portions per feeding (1–10) and per local day (1–20, scheduled feedings included), a pump's least time between switches (30–3600 s). The device's reported state (on, brightness, override) is kept on the output. Managed with `iot.manage`.
- **Commands:** `device_commands`, created only by definer functions: `app_device_command` for a person (`iot.command.send`, plan feature `iot`, `Idempotency-Key` required) and `app_leak_automation` for the leak rule. `app_device_command_insert` checks that the device is live and the command fits the output and its limits, whoever sends it, and refuses a person's command to an output whose device reports a manual override (`output_overridden`). A feeder's day is portions sent today plus portions scheduled; a pump's interval applies to people, and automation may only switch pumps off. A newer command for an output expires an unsent one (`superseded`). Status moves forward only (pending → sent → acknowledged | rejected | failed; pending → expired); a trigger keeps the rest of the row fixed and refuses deletes. Every command writes an audit row.
- **Delivery:** MQTT devices get commands from the gateway, woken by `NOTIFY device_commands` with a 2-second poll as a safety net: `app_device_commands_claim` marks a batch sent (`SKIP LOCKED`, so several gateways can run) and each is published with QoS 1 to `…/commands`; the device answers on `…/commands/ack`, which the broker lets only that device publish. HTTP devices poll `GET /devices/:id/commands/pending` and answer `POST /devices/:id/commands/:commandId/ack` (Basic authentication). `app_device_command_ack` records the result and the output's state; a late answer changes nothing. A sent command with no answer within `COMMAND_ACK_SECONDS` (30) fails `no_ack`; one never collected expires `not_sent` (2 minutes for a person, 10 for automation, 24 hours for a schedule). The gateway runs `app_device_commands_expire` every 10 s and the worker every minute.
- **Schedules:** `PUT /devices/:id/config` (`iot.command.send`, idempotency key) saves an insert-only `device_configs` version (lights on/off times and brightness, feedings and portions, the branch's time zone) after checking every limit, and sends it as a `config.apply` command. The device runs it locally, so lights and feeding continue without a connection; its acknowledgment (or a status message with `configVersion`) sets `devices.config_applied_version`. Screens show the latest version against the version the device runs.
- **Leak rule:** `automation_rules`, one per tank and kind (`leak_pumps_off`), off until a person with `iot.manage` turns it on. When a leak alert opens (already confirmed under ADR-041), `app_device_alert_opened` first calls `app_leak_automation`, which sends a switch-off to every active pump on the tank's live devices; the alert email says how many. An automatic command that is refused, unanswered or never delivered emits `device_command.failed` to the alert recipients, and the worker emails them to treat the pump as still running. Nothing is ever switched on automatically. AI cannot create commands or rules.
- **Status:** the status message (MQTT `…/status` or `POST /devices/:id/status`) may carry `outputs` (per key: on, brightness, override) and `configVersion`. `app_device_report_status` updates the outputs and appends to insert-only `device_firmware` when the reported version changes.
- **Firmware:** `firmware_approvals`, one per manufacturer and model (case-insensitive) with the approved version (`iot.manage`). `firmwareStatus` compares the reported version exactly: approved, differs, no approval, or unknown. ABOS installs no firmware.
- **Screens:** web-admin device page: Equipment (controls with the last command's status, override badge, add and edit outputs), Schedule (editor, version and delivery), Commands (log); firmware status in the device facts; Settings › Approved firmware; the tank's Sensors card has the leak rule switch. The simulator answers commands (`--output`, `--override`, `--reject`, `--silent`).

**Why:** checking limits in the database means a bug in any caller cannot pass them. Waiting for an acknowledgment, and failing loudly when none comes, is how a person knows equipment actually changed; schedules on the device keep fish fed and lights cycling when the network fails, which a cloud-timed command could not. A local switch winning over the cloud, and automation that can only switch a pump off, keep the device and the person in charge of anything that could harm livestock.

**Consequences:**

- A device must implement the command and acknowledgment protocol, report overrides, enforce its own limits too, and run schedules itself; ABOS cannot make a device that ignores commands safe.
- Heaters, CO2, dosing pumps and other outputs are not controllable; adding one needs its own limits and a decision.
- A feeder's daily limit counts portions ABOS sent; feedings a person gives by hand at the tank are not known.
- Firmware updates stay manual.
