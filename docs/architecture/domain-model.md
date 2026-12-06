# Domain model: stock, livestock, costing and breeding

This page covers the parts of ABOS that differ from ordinary retail software: live animals that die, grow and breed, and the money that follows them. The tables are in [../database/er-diagram.md](../database/er-diagram.md).

## 1. Two stock ledgers

ABOS keeps two kinds of stock, each with its own append-only ledger.

| | Products | Livestock |
|---|---|---|
| Examples | Food, filters, heaters, medications | Fish, shrimp, snails, plants, corals |
| Unit of stock | Product variant at a location | Livestock batch in a tank |
| Ledger | `inventory_movements` | `livestock_movements` |
| Balance | `inventory_balances` (variant × location) | `livestock_batch_positions` (batch × tank) |
| Owning module | `inventory` | `livestock` |

They are separate because a livestock batch has state that a product never has: a species, health and quarantine status, a tank, mortality, growth stages and parentage. Folding both into one polymorphic ledger would put nullable livestock columns on every product movement (ADR-004).

What the two share:

- Movement rows are never updated or deleted. A mistake is corrected by a reversing movement that references the original.
- Every movement carries `tenant_id`, `branch_id`, a movement type, a signed quantity, a unit cost, the source document (sale, receipt, transfer, mortality, adjustment, breeding transfer), the user, and an idempotency key.
- Balance rows are a cache of the ledger, maintained in the same transaction. A nightly job and a test both check that balances equal the sum of movements.
- Available quantity is `on_hand - reserved`. Reservations come from carts, open orders and parked POS sales, and expire.

## 2. A sale line points at exactly one thing

`sale_items` and `order_items` reference either a `product_variant_id` or a `livestock_batch_id`, never both, enforced by a CHECK constraint. A livestock line may also name a specific `livestock_item_id` for a high-value animal (spec §3.3).

The POS lists livestock as a species listing (for example "Neon tetra, 2–3 cm") with a shelf price, and when the line is added it picks a batch: first the one the cashier chose, otherwise the oldest saleable batch at that branch (first in, first out). Only batches with status `saleable` and positive availability qualify. Batches in `quarantine`, `on_hold` or `sick` are never sellable.

## 3. Livestock batch lifecycle

```mermaid
stateDiagram-v2
  [*] --> quarantine: new stock (opening, receipt or breeding release)
  [*] --> saleable: quarantine waived for the species group
  quarantine --> saleable: released (early needs a permission and a reason)
  quarantine --> on_hold
  quarantine --> sick
  saleable --> on_hold: health concern
  saleable --> sick
  saleable --> quarantine: back to quarantine
  on_hold --> saleable: cleared
  on_hold --> quarantine
  sick --> quarantine
  sick --> saleable: recovered
  saleable --> depleted: on hand reaches 0 (automatic)
  quarantine --> depleted
  on_hold --> depleted
  sick --> depleted
  depleted --> saleable: a void restores heads (earlier status)
  depleted --> [*]
```

- Status changes are recorded in `livestock_status_events` with the person and the reason, so the release decision is auditable.
- A batch can be split across tanks; each position has its own quantity. A transfer between tanks is a pair of movements.
- As built (Milestone 6a, ADR-027): there is no `received` status, `sick` was added, and `depleted` is set and cleared only by the ledger. The quarantine period is configurable per tenant (default 14 days) and per species group, which can also waive it. Releasing early needs the `livestock.quarantine.release_early` permission and a reason.

## 4. Mortality

Every mortality event records the quantity, date, tank, batch, possible cause, observations, the staff member, and the financial impact (spec §3.3). Recording it:

1. Writes a `livestock_mortality` row.
2. Writes a `mortality` movement that lowers the batch position, so availability drops at once (spec: "Mortality must automatically reduce available livestock inventory").
3. Computes the cost of the dead animals at the batch's current unit cost and posts it to finance (section 5).
4. Emits `livestock.mortality.recorded`, which feeds the mortality-rate analytics and, above a threshold, a health alert on the tank.

Mortality in transit is recorded on the goods receipt and never enters saleable stock; it is a supplier claim or a transit loss, not shop mortality.

## 5. Livestock costing

The spec's example: 100 guppies bought at ₱10 each (₱1,000), 5 die, 20 are sold, 75 remain. It asks that acquisition cost and the treatment of mortality be tracked separately, with the method configurable (spec §3.11).

ABOS keeps a cost pool per batch:

| Field | Meaning |
|---|---|
| `acquisition_cost` | What was paid, including freight and other landed costs allocated on receipt. Never changes after receipt except through a cost adjustment |
| `unit_cost` | Current carrying cost per head |
| Movements | Each carries `unit_cost` at the time, so cost of goods sold and losses are exact |

Each tenant chooses one of two mortality policies (D-5, confirmed 2026-12-05; new tenants start on "expense as loss"):

| Policy | Mortality of 5 | Sale of 20 | Remaining 75 |
|---|---|---|---|
| **Expense as loss** (default) | ₱50 posted to *Livestock mortality loss*; unit cost stays ₱10 | Cost of goods sold ₱200 | Carried at ₱750 |
| **Absorb as normal loss** | No separate expense; the ₱1,000 is spread over the 95 survivors, unit cost ≈ ₱10.53 | Cost of goods sold ≈ ₱210.53 | Carried at ≈ ₱789.47 |

Under absorption, if a batch dies out entirely, the value left in its pool is booked as a mortality loss, since no survivors remain to carry it. A void of a mortality puts back exactly the value it took. Expensing is the default because it shows the owner what dying stock costs them, which the spec's first problem statement is about. With absorption, mortality is still recorded and reported in head count; only the accounting differs.

Other cost events:

- **Feed and care**: the cost of food and medication consumed by a tank can be allocated to its batches (optional, Business plan). Without it, those costs stay operating expenses.
- **Breeding**: the cost of a breeding event (parent upkeep, food, utilities if allocated) goes into the pool of the fry batch it produces (section 6).
- **Write-down**: a batch that is not saleable at cost (stunted, culled) can be written down with a reason and a permission.

Product inventory uses weighted-average cost by default. FIFO is an open option for tenants whose accountant requires it.

## 6. Breeding

Spec lifecycle: breeding pair → breeding event → eggs → fry → juveniles → adult stock → sales (spec §3.6). Built in Milestone 7b (ADR-031).

```mermaid
flowchart LR
  stock[livestock_batch<br/>saleable] -->|set aside, or status change| brood[broodstock batch<br/>never sold]
  brood --> pair[breeding_pair<br/>tagged sire + dam, or group batches]
  pair --> event[spawn<br/>breeding_event]
  event --> fry[fry_batch<br/>eggs → fry → juvenile → grow-out]
  fry -->|losses, recounts, moves, growth| fry
  feed[feed from stock<br/>direct costs<br/>treatment doses] -->|cost pool| fry
  fry -->|partial releases| batch[livestock_batch<br/>origin = bred]
  fry -->|close| loss[breeding loss]
  batch --> sale[sales]
```

- **Broodstock** is ordinary livestock with the `broodstock` status: in the livestock ledger, valued, never saleable. Part of a batch is set aside into a new broodstock batch with its share of value; tagged animals move one by one.
- A **fry batch** is work in progress, not stock. Its count, stage, tank and cost pool change only through its insert-only ledger (`fry_batch_entries`), so hatch and survival rates come from records, not entered numbers. Losses and recounts change heads only; the survivors carry the pool.
- **The pool** holds feed taken from stock, direct costs (paid, or allocated from a booked expense) and the fry share of treatment doses. Its value sits in 1230 Livestock in breeding.
- **Release** creates a `livestock_batch` with `origin = bred`, `source_fry_batch_id` and round(pool × heads ÷ count) of the pool, saleable by default (quarantine if the tenant asks). From then on it is ordinary livestock. Releases can be partial; closing a batch books what is left in the pool as a breeding loss.
- **Parentage** is kept: each released batch links back to its fry batch, spawn and pair, and released tagged animals name the pair's sire and dam (spec: "maintain traceability between parent stock and offspring").

## 7. Receiving livestock

Spec workflow A, as ABOS models it:

1. A purchase order lists species listings and quantities (or a supplier's catalog lines).
2. A **shipment** records the supplier reference, expected arrival, and import documents.
3. The **goods receipt** records, per line: heads accepted, rejected and dead on arrival, condition, inspection notes and the tank the accepted heads go into. (Photos and acclimation times are planned.)
4. Posting the receipt creates one `livestock_batch` per line in `quarantine` status (or `saleable` when the group is waived), writes `receipt` movements for live animals only, allocates landed cost, and creates the supplier payable.
5. Dead-on-arrival counts become a supplier claim line (shown on supplier performance), not mortality.
6. The batch is placed in the tank named on the receipt line (a quarantine tank, unless the group is waived). Built in Milestone 6b (ADR-029).
7. At the till, the oldest saleable batches are sold first; returned animals never go back on sale, and may enter a new quarantine batch.

## 8. Tanks and water quality

- A **tank** belongs to a branch (shop tanks), a customer aquarium (service clients), or a breeding area. It has volume, dimensions, water type (freshwater, brackish, marine, reef) and a system group (several tanks on one sump share water).
- Readings come from manual entry, a service visit, or a device. Each records its parameter, value, unit, method (test strip, liquid kit, meter, sensor), and source.
- Thresholds are not global (spec §3.4). The effective safe range for a tank is the intersection of the ranges of the species stocked in it, from the knowledge base, narrowed by the aquarium-type profile, and overridable per tank. When the intersection is empty, the tank is flagged as an incompatible mix.
- As built (Milestone 7a, ADR-030): the aquarium-type profile is a global water profile published by platform knowledge staff with a source per range; a tank points at one. An override replaces the knowledge range for its parameter. Without knowledge a value has "no reference range". A test is several readings taken together; it can cover every tank of the same system group. Readings keep the range they were judged against.
- Treatments (ADR-030) put their batches in `sick` while they run. A dose from stock leaves product inventory and joins the treated batches' cost pools, split by live heads, so medication is part of what the animals cost.

## 9. Customer aquariums and data ownership

A customer who uses the customer app owns their aquariums. A shop that serves them (sales, recommendations, maintenance contracts) sees them only through a **share grant** that the customer accepts and can revoke (spec §11, ADR-008).

A maintenance company that registers a client's tank itself (the client has no app) owns that record as tenant data. If the client later joins the app, the tank can be linked to the client's account with their consent.

As built in Milestone 10a (ADR-036): the customer's aquariums are separate from shop tanks (`customer_aquariums` and the rows under it, keyed by `owner_user_id`). Their water ranges come only from the published species they hold. A shop links through its code, and the customer shares chosen aquariums read-only; every shop read is logged for the customer. Ending a link revokes its shares.

## 10. Services

Spec workflow (§3.9): request → quotation → approval → assignment → scheduled appointment → work record → readings and photos → service report → invoice. A recurring contract generates appointments from its schedule, and its billing follows the contract terms. A technician's visit can consume products from a van stock location, which writes ordinary inventory movements.

## 11. Invariants the tests must check

- Balances equal the sum of movements, for both ledgers.
- Saleable availability never counts quarantined, on-hold or sick batches.
- Mortality, sales and transfers never take a position below zero online. Offline exceptions go to reconciliation.
- Every sale line references exactly one stock source.
- Every posted business document balances in the journal (debits equal credits).
- No row of one tenant is visible to or referenced by another tenant (composite foreign keys on `(tenant_id, id)`).
