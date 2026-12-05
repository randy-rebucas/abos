# Notes on the spec

[abos-spec.md](abos-spec.md) is kept exactly as the owner wrote it. This page records where the architecture interprets it, fills a gap, or needs a decision. Each item names the spec section and where it is handled.

## Interpretations

| Spec | Reading | Handled in |
|---|---|---|
| §5 "modular monolith" with §16 `services/` folder | `services/` start as modules inside `api` and `worker`; extracted only on measured need | ADR-002 |
| §3.1 POS in Phase 2, livestock in Phase 3 (§18) | Phase 2 POS sells products and services; livestock lines arrive in Phase 3 with batches. The sale-line model allows both from the start | domain-model §2 |
| §3.11 "configurable costing methods" | Weighted average for products (FIFO optional); livestock cost pool per batch with two mortality policies | domain-model §5 |
| §3.4 species-specific thresholds | Effective tank range = intersection of stocked species' ranges, narrowed by aquarium type, overridable per tank | domain-model §8 |
| §3.4 aquarium-type profiles | Global water profiles curated by platform knowledge staff with a source per range; nothing seeded; no reference range without knowledge | ADR-030 |
| §3.4 configurable parameters | A fixed catalogue of the 11 listed parameters with fixed units; a tank uses any of them. Custom parameters are not supported yet | ADR-030 |
| §3.4 tank systems | A tank's system group (shared sump); one water test can be recorded on every tank of the group | ADR-030 |
| §3.5 health assessments, symptoms | Observations from a fixed list of visible signs with severity and notes; never a diagnosis | ADR-030 |
| §3.5 treatment and medication records | Treatments of batches or a tank; doses as given (no dosing advice); a dose from stock adds its cost to the batches | ADR-030 |
| §3.5 health alerts | Care overview and outbox events (out-of-range water, severe observations); delivery to people comes with notifications | ADR-030 |
| §3.6 breeding lifecycle (pair → event → eggs → fry → juveniles → adult stock) | Parents are livestock batches with the `broodstock` status (never sold); a spawn starts a fry batch, work in progress with its own ledger and cost pool, until heads are released into livestock batches (origin `bred`) | ADR-031 |
| §3.6 breeding cost analysis, §C breeding profitability | Feed from stock, direct costs (paid or allocated from a booked expense) and treatment doses go into the fry batch's pool; released heads carry their share; what is left at closing is a breeding loss. The breeding report sets offspring sales against their cost | ADR-031 |
| §9 breeding endpoints | `POST /breeding/events` records a spawn and creates its fry batch, so there is no separate `POST /breeding/batches`; fry batch actions sit under `/breeding/batches/:id/…`. The spec's `breeding_batches`, `breeding_eggs` and `breeding_transfers` tables are `fry_batches` and their entries (eggs are the `eggs` stage; transfers are `transfer` entries) | ADR-031 |
| §11 customer data stays private | Customer app data is owned by the customer and shared to shops by grant | ADR-008 |
| §4.3 compatibility engine | Deterministic rules decide the verdict; the LLM only explains | ai-and-safety §3 |
| §15 separate control plane | A protected area of web-admin with its own API surface, at first | ADR-006 |
| §3.1 "Multiple payment methods" | Recorded with a reference (cash, card on the shop's terminal, GCash, Maya, QR Ph, bank transfer); a gateway comes later (D-3) | ADR-022 |
| §9 POS endpoints | The spec's paths are kept (`/sales`, `/sales/:id/refund`, `/cash-sessions`, `/cash-sessions/:id/close`); setup, lookup and readings sit under `/pos/` | ADR-022 |
| §3.1 "Discounts and promotions", §1 "Volume-based discounts" | Promotions by scope with a minimum quantity; the best one per line applies, or a permitted manual discount | ADR-022 |
| §3.1 "Offline transaction support" | Offline-enabled terminals number sales from pre-issued invoice blocks; a till queues sales for up to 72 hours and sends them when back online; every offline sale is accepted and stock shortfalls, late sales and price differences go to a reconciliation queue | ADR-023 |
| §12 hardware integration through a local bridge | `apps/hardware-bridge`: a Node service on 127.0.0.1 with a Windows tray icon for network and shared printers and the cash drawer; scales stay on WebSerial | ADR-011, ADR-023 |
| §3.1 "Customer loyalty", §1 B "Wholesale pricing" and "B2B customer accounts" | Points earned per amount spent and redeemed as a tender, with optional expiry; credit sales to customers with a limit and terms, collections and aging; price lists with volume tiers per wholesale customer | ADR-024 |
| §3.1 "Accounting" (finance) | Accrual books with a Philippine SME chart per tenant: automatic journals from every document, manual journals, a monthly lock, expenses, supplier payments and aging, trial balance (Milestone 5b); P&L, balance sheet, cash flow (direct), branch profitability, sales and VAT summaries (Milestone 5c). Livestock profitability waits for Milestone 6; BIR forms wait for the tax adviser | ADR-025, ADR-026 |
| §9 `POST /species/identify` and `POST /ai/fish-identification` | Same capability. `POST /species/identify` is built (Milestone 8b, ADR-033); photos are uploaded first to `POST /identification-photos`, because the API takes files as raw bodies. The alias is not built | Done (8b) |
| §4.2 care assistant and §4.5 health assistant; §9 `POST /ai/fish-health-assessment` | Built as private chat threads for shop staff under `/assistant/conversations` (Milestone 9a, ADR-034); customers get them in Milestone 10. Every statement cites published knowledge, the business's documents or its records. The health assistant shows possibilities, never a diagnosis, never treatment or doses, and may propose a health observation that a person confirms. Threads are deleted 180 days after their last message. The `/ai/fish-health-assessment` route is not built | Done (9a) |
| §4.5 health input "tank history" | Read from the batch's and tank's records: the last 30 days' observations and deaths, active treatments (without details) and the latest water readings | Done (9a) |
| §4.1 identification input "optional video" | Not built: up to four photos instead (owner decision 2026-12-05). Video needs frame extraction on the server | Later |

## Gaps the spec does not cover

1. **Philippine tax and receipts.** BIR invoicing (sequential invoices, VAT breakdown, senior citizen and PWD discounts, X/Z readings, accumulated grand total, POS/CAS registration, e-invoicing). Built in Milestone 4a with each tenant registering its own terminals (D-4, ADR-012, ADR-022). Still to confirm with a tax adviser: which goods qualify for the senior/PWD discount, the grand total definition, the receipt wording, and e-invoicing. The electronic journal (text as printed and CSV, per terminal and business date, archived after each Z reading) came with Milestone 4b (ADR-023); its format also needs the tax adviser.
2. **Philippine privacy law.** The Data Privacy Act of 2012 (RA 10173) and NPC registration duties for ABOS as processor and tenants as controllers. Spec §13 says "applicable local and international privacy compliance".
3. **Live animal and wildlife regulation.** BFAR rules on importing and moving live aquatic animals, and CITES for corals and some species (spec §3.3 "where legally permitted", §3.10 shipping restrictions). The knowledge model has `legal_notes` and storefront `shipping_rules`; the data itself needs a source and an owner. Decision D-8, resolved 2026-12-05: platform knowledge staff curate species with a citation for every fact, and nothing is seeded (ADR-028).
4. **Payment gateways and subscription billing.** The spec names neither. Philippine options (PayMongo, Xendit, Maya, GCash) differ on recurring billing; a merchant of record such as Paddle is another route. Decision D-3.
5. **Offline overselling of livestock.** Not addressed. Handled with a reconciliation queue, built in Milestone 4b for products (ADR-023); livestock lines join it in Milestone 6. Overview §7.
6. **Units of sale.** Plants and coral frags are often sold by bunch, portion, length or weight, not head count. Stock units are declared per listing. Overview §6.
7. **Returns of livestock.** Refund rules for live animals (dead on arrival at the customer's home, guarantees) are not in the spec. A return movement exists; policy is per tenant. To design in Phase 3.
8. **Data migration for new tenants.** Importing existing products, customers and opening stock from spreadsheets. Needed for onboarding; planned with Phase 2. Products, opening stock, suppliers and supplier prices import from CSV or XLSX since Milestone 3 (preview first; all rows or none). Customers import since Milestone 5a, with opening points, credit limits and opening balances.
9. **Notifications channel costs.** SMS is the expected channel in the Philippines and is metered; it belongs in usage metering with AI and telemetry (spec §14).
10. **Team size.** The spec's durations (§18) assume "a capable development team". The milestone plan in [../architecture/roadmap.md](../architecture/roadmap.md) is sized for one developer working with Claude, so it splits phases into smaller milestones.
