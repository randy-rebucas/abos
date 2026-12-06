# Entity-relationship diagram

The logical data model, split by domain. It shows the key columns and relationships, not every column. The physical schema is written milestone by milestone as Drizzle schema and migrations; this page is updated when it changes.

Conventions for every table:

- `id uuid` primary key (UUID v7, so rows sort by creation time).
- Tenant-owned tables have `tenant_id`, RLS enabled, and composite foreign keys `(tenant_id, x_id)` to other tenant tables (ADR-003).
- `created_at`, `updated_at` (`timestamptz`), and `created_by` where a person acts.
- Money is `bigint` minor units plus `currency char(3)` (ADR-007).
- Status columns are `text` with CHECK constraints.
- Ledger tables (`*_movements`, `journal_entry_lines`, `audit_logs`, `outbox_events`) are insert-only; triggers refuse UPDATE and DELETE.

## 1. Platform: tenancy, access, subscriptions

```mermaid
erDiagram
  tenants ||--o{ branches : has
  tenants ||--o{ warehouses : has
  branches ||--o{ warehouses : "may own"
  tenants ||--|| tenant_settings : has
  tenants ||--o{ tenant_domains : has
  users ||--o{ memberships : has
  tenants ||--o{ memberships : has
  memberships }o--o{ roles : "membership_roles"
  memberships }o--o{ branches : "membership_branches (scope)"
  tenants ||--o{ roles : defines
  roles }o--o{ permissions : role_permissions
  tenants ||--o{ tenant_subscriptions : has
  subscription_plans ||--o{ tenant_subscriptions : "subscribed to"
  subscription_plans ||--o{ plan_entitlements : grants
  tenants ||--o{ tenant_entitlement_overrides : has
  tenants ||--o{ tenant_usage : meters
  tenants ||--o{ audit_logs : records
  users ||--o{ platform_role_grants : has

  tenants {
    uuid id PK
    text name
    text slug UK
    text status
    char3 base_currency
    text country
    text timezone
  }
  branches {
    uuid id PK
    uuid tenant_id FK
    text code
    text name
    text timezone
    text tin_branch_code
  }
  warehouses {
    uuid id PK
    uuid tenant_id FK
    uuid branch_id FK
    text kind "store|warehouse|van|breeding"
  }
  users {
    uuid id PK
    citext email UK
    text name
    text kind "staff|customer|supplier"
    bool mfa_enabled
  }
  memberships {
    uuid id PK
    uuid tenant_id FK
    uuid user_id FK
    text status
    bool all_branches
  }
  roles {
    uuid id PK
    uuid tenant_id FK
    text name
    bool system
  }
  permissions {
    text key PK
    text module
    text description
  }
  subscription_plans {
    uuid id PK
    text code UK
    text name
    int version
  }
  plan_entitlements {
    uuid plan_id FK
    text feature_key
    int limit_value
  }
  tenant_subscriptions {
    uuid id PK
    uuid tenant_id FK
    uuid plan_id FK
    text status
    text billing_cycle
    timestamptz current_period_end
  }
  tenant_usage {
    uuid tenant_id FK
    text meter
    date period
    bigint quantity
  }
  audit_logs {
    uuid id PK
    uuid tenant_id "nullable for platform"
    uuid actor_id
    text action
    text entity_type
    uuid entity_id
    jsonb metadata
  }
```

## 2. Catalog, inventory and procurement

```mermaid
erDiagram
  product_categories ||--o{ products : groups
  products ||--o{ product_variants : has
  product_variants ||--o{ product_barcodes : has
  products ||--o{ product_images : has
  product_variants ||--o{ inventory_balances : "stock at"
  warehouses ||--o{ inventory_balances : holds
  product_variants ||--o{ inventory_movements : moves
  warehouses ||--o{ inventory_movements : at
  stock_transfers ||--o{ inventory_movements : produces
  stock_adjustments ||--o{ inventory_movements : produces
  suppliers ||--o{ supplier_products : offers
  product_variants ||--o{ supplier_products : "supplied as"
  suppliers ||--o{ purchase_orders : receives
  purchase_orders ||--o{ purchase_order_items : has
  purchase_orders ||--o{ shipments : "arrives as"
  shipments ||--o{ goods_receipts : "received by"
  goods_receipts ||--o{ goods_receipt_lines : has
  goods_receipt_lines ||--o{ inventory_movements : "posts (products)"

  products {
    uuid id PK
    uuid tenant_id FK
    text name
    text kind "product|service"
    text stock_unit
    bool track_expiry
  }
  product_variants {
    uuid id PK
    uuid tenant_id FK
    uuid product_id FK
    text sku
    bigint price
    text tax_class
    int reorder_level
  }
  inventory_balances {
    uuid tenant_id FK
    uuid variant_id FK
    uuid warehouse_id FK
    numeric on_hand
    numeric reserved
    bigint avg_unit_cost
  }
  inventory_movements {
    uuid id PK
    uuid tenant_id FK
    uuid variant_id FK
    uuid warehouse_id FK
    text type
    numeric quantity
    bigint unit_cost
    text source_type
    uuid source_id
    text lot
    date expiry
    uuid reverses_id
    text idempotency_key UK
  }
  purchase_order_items {
    uuid id PK
    uuid po_id FK
    uuid variant_id "nullable"
    uuid species_listing_id "nullable"
    numeric quantity
    bigint unit_cost
  }
  goods_receipt_lines {
    uuid id PK
    uuid receipt_id FK
    numeric shipped
    numeric received_alive
    numeric dead_on_arrival
    text condition
    text inspection_notes
  }
```

## 3. Aquatic knowledge (global)

Built in Milestone 6a (ADR-028). No `tenant_id` except `species_listings`, which is the tenant's sellable view of a species (ADR-009). Platform knowledge staff edit the working copy in `species` and its `species_citations`; publishing copies both into an insert-only `knowledge_versions` row, which is all tenants read. Every fact with a value needs a citation before publishing (D-8).

```mermaid
erDiagram
  species ||--o{ species_citations : "facts cited"
  knowledge_sources ||--o{ species_citations : cited
  species ||--o{ knowledge_versions : "published as"
  species ||--o{ species_listings : "listed by tenants"

  species {
    uuid id PK
    text scientific_name UK "case-insensitive"
    text_array common_names
    text species_group "freshwater_fish|brackish_fish|marine_fish|shrimp|snail|crab|other_invertebrate|aquatic_plant|coral|other"
    text order_name
    text family
    text water_type "freshwater|brackish|marine"
    numeric temperature_min_max "°C"
    numeric ph_min_max
    numeric hardness_min_max "dGH"
    numeric salinity_min_max "specific gravity"
    text diet
    text temperament
    numeric adult_size_cm
    int min_tank_liters
    text care_level
    int min_group_size
    bool reef_safe
    text compatibility_notes
    text legal_notes "BFAR, CITES"
    text cites_appendix
    text status "draft|published|archived"
    int published_version
    bool unpublished_changes
  }
  species_citations {
    uuid species_id FK
    text fact "taxonomy|water_type|temperature|ph|hardness|salinity|diet|temperament|adult_size|min_tank|care_level|group_size|reef_safe|compatibility|legal"
    uuid source_id FK
    text note
  }
  knowledge_sources {
    uuid id PK
    text title
    text publisher
    text url
    text licence
  }
  knowledge_versions {
    uuid id PK
    text entity_type "species"
    uuid entity_id
    int version
    jsonb data "fields and citations"
    uuid published_by
  }
  species_listings {
    uuid id PK
    uuid tenant_id FK
    text code UK
    text name
    uuid species_id FK "nullable"
    text scientific_name "only when not linked"
    text species_group
    text size_grade
    bigint price
    text tax_class
    bool individual_tracking
    text status
  }
```

Later milestones add pair compatibility rules, diseases and care guides (Milestones 7–8) on the same pattern: a working copy, citations and published versions.

## 4. Livestock, tanks, health and breeding

Built in Milestone 6a: `tanks`, `livestock_settings`, `quarantine_policies`, `livestock_batches`, `livestock_positions`, `livestock_items`, `livestock_movements`, `livestock_mortalities`, `livestock_status_events` (ADR-027). Milestone 6b added `livestock_transfers` and `livestock_write_downs`, and livestock references on purchase order, goods receipt, sale, return and POS exception lines (ADR-029). Milestone 7a added water profiles (global, curated like species), tank overrides, water tests and readings, maintenance schedules and logs, health observations, treatments, treatment batches and doses (ADR-030). Milestone 7b added broodstock assignments, breeding pairs and their parents, spawns (`breeding_events`), fry batches with their insert-only ledger (`fry_batch_entries`), growth records, feedings, direct costs, releases and treatment fry batches, plus `source_batch_id` and `source_fry_batch_id` on livestock batches (ADR-031). Device alerts (12) are still the plan.

```mermaid
erDiagram
  species_listings ||--o{ livestock_batches : "stocked as"
  warehouses ||--o{ livestock_batches : "held in"
  warehouses ||--o{ tanks : has
  livestock_batches ||--o{ livestock_positions : "is in"
  tanks ||--o{ livestock_positions : holds
  livestock_batches ||--o{ livestock_movements : moves
  livestock_batches ||--o{ livestock_items : "individuals (optional)"
  livestock_batches ||--o{ livestock_status_events : status
  livestock_batches ||--o{ livestock_mortalities : loses
  livestock_mortalities ||--|{ livestock_movements : posts
  livestock_batches ||--o{ livestock_transfers : "moved between tanks"
  livestock_batches ||--o{ livestock_write_downs : "written down"
  goods_receipt_lines |o--o| livestock_batches : "creates"
  sale_lines }o--o| livestock_batches : "sold from"
  water_profiles ||--o{ tanks : "aquarium type (7a)"
  water_profiles ||--o{ water_profile_citations : "sourced by"
  tanks ||--o{ tank_parameter_ranges : "overrides"
  tanks ||--o{ water_tests : "tested"
  water_tests ||--|{ water_readings : values
  tanks ||--o{ tank_maintenance_schedules : planned
  tank_maintenance_schedules ||--o{ tank_maintenance_logs : completed
  tank_maintenance_logs |o--o| water_tests : "readings taken"
  livestock_batches ||--o{ health_observations : observed
  livestock_treatments ||--|{ treatment_batches : covers
  livestock_batches ||--o{ treatment_batches : treated
  livestock_treatments ||--o{ treatment_doses : given
  treatment_doses }o--o| product_variants : "from stock"
  tanks ||--o{ tank_alerts : "alerts (M7, M12)"
  livestock_batches ||--o{ broodstock_assignments : "set aside from"
  broodstock_assignments }o--|| livestock_batches : "into broodstock"
  breeding_pairs ||--|{ breeding_pair_parents : parents
  breeding_pair_parents }o--|| livestock_batches : "broodstock batch"
  breeding_pair_parents }o--o| livestock_items : "tagged animal"
  breeding_pairs ||--o{ breeding_events : spawns
  breeding_events ||--|| fry_batches : starts
  fry_batches ||--|{ fry_batch_entries : ledger
  fry_batches ||--o{ fry_growth_records : measured
  fry_batches ||--o{ fry_feedings : fed
  fry_feedings }o--o| product_variants : "from stock"
  fry_batches ||--o{ fry_costs : "direct costs"
  fry_batches ||--o{ fry_releases : releases
  fry_releases ||--|| livestock_batches : "creates (origin bred)"
  livestock_treatments ||--o{ treatment_fry_batches : covers
  fry_batches ||--o{ treatment_fry_batches : treated

  livestock_settings {
    uuid tenant_id PK
    text mortality_policy "expense|absorb (D-5)"
    int default_quarantine_days "14"
  }
  quarantine_policies {
    uuid tenant_id FK
    text species_group
    int quarantine_days "null: default"
    bool waived
  }
  livestock_batches {
    uuid id PK
    uuid tenant_id FK
    text number UK "LB-000001"
    uuid listing_id FK
    uuid species_id "copied from the listing"
    uuid warehouse_id FK
    text origin "opening|purchase|bred|other"
    uuid supplier_id "nullable"
    date acquired_on
    int quantity_received
    bigint acquisition_cost
    int on_hand "ledger cache"
    bigint value "cost pool, ledger cache"
    text status "quarantine|saleable|on_hold|sick|broodstock|depleted"
    uuid source_batch_id "broodstock set aside from (7b)"
    uuid source_fry_batch_id "released from (7b)"
    date quarantine_until
  }
  livestock_positions {
    uuid tenant_id FK
    uuid batch_id FK
    uuid tank_id FK "nullable: no tank"
    int on_hand
  }
  livestock_movements {
    uuid id PK
    uuid tenant_id FK
    uuid batch_id FK
    uuid tank_id FK
    uuid item_id FK
    text type "opening|mortality|mortality_void (6b adds receipt, sale, transfer)"
    int quantity
    bigint value
    bigint unit_cost
    int on_hand_after
    bigint value_after
    text source_type
    uuid source_id
  }
  livestock_mortalities {
    uuid id PK
    uuid tenant_id FK
    text number UK "MOR-000001"
    uuid batch_id FK
    uuid tank_id FK
    uuid item_id FK
    int quantity
    date occurred_on
    text cause
    text observations
    text policy
    uuid recorded_by
    timestamptz voided_at
  }
  livestock_status_events {
    uuid id PK
    uuid batch_id FK
    text from_status
    text to_status
    text reason
    bool early_release
    date quarantine_until
  }
  livestock_items {
    uuid id PK
    uuid tenant_id FK
    uuid batch_id FK
    text tag UK
    text sex
    date hatched_on
    uuid sire_id
    uuid dam_id
    uuid tank_id
    text status "alive|dead|sold"
  }
  livestock_transfers {
    uuid id PK
    uuid tenant_id FK
    text number UK "LT-000001"
    uuid batch_id FK
    uuid from_tank_id FK "null: no tank"
    uuid to_tank_id FK "null: no tank"
    uuid item_id FK "tracked animal"
    int quantity
  }
  livestock_write_downs {
    uuid id PK
    uuid tenant_id FK
    text number UK "LW-000001"
    uuid batch_id FK
    bigint amount
    text reason
  }
  tanks {
    uuid id PK
    uuid tenant_id FK
    uuid warehouse_id FK
    text code UK
    text purpose "display|quarantine|holding|hospital|breeding|grow_out|other"
    text water_type
    numeric volume_liters
    text system_group
    text status "active|retired"
  }
  water_tests {
    uuid id PK
    uuid tenant_id FK
    uuid tank_id FK
    timestamptz measured_at
    text method "test_strip|liquid_kit|meter|sensor|lab"
    text source "manual|maintenance (device: M12)"
    timestamptz voided_at
  }
  water_readings {
    uuid id PK
    uuid test_id FK
    text parameter
    numeric value
    numeric range_min "as judged"
    numeric range_max
    text evaluation "in_range|low|high|no_reference"
  }
  livestock_treatments {
    uuid id PK
    text number UK "TR-000001"
    uuid warehouse_id FK
    uuid tank_id "whole tank"
    text status "active|closed"
    text outcome
  }
  treatment_doses {
    uuid id PK
    uuid treatment_id FK
    text medication
    text amount "as given"
    uuid variant_id "from stock"
    numeric quantity
    bigint cost
  }
  fry_batches {
    uuid id PK
    uuid tenant_id FK
    uuid event_id FK
    uuid pair_id FK
    text number "FB-"
    text status "active|closed"
    text stage "eggs|fry|juvenile|grow_out"
    int count "derived from entries"
    bigint value "cost pool, derived"
    uuid tank_id
  }
  fry_batch_entries {
    uuid id PK
    uuid fry_batch_id FK
    text type "start|hatch|stage|loss|recount|transfer|feed_cost|direct_cost|direct_cost_void|treatment_cost|release|write_off"
    int quantity
    bigint value
    int count_after
    bigint value_after
    text source_type
    uuid source_id
  }
  fry_releases {
    uuid id PK
    text number "FR-"
    int quantity
    bigint value "share of the pool"
    uuid batch_id FK "new livestock batch"
    text status "saleable|quarantine"
  }
```

## 5. Customers, sales, finance

```mermaid
erDiagram
  customers ||--o{ customer_addresses : has
  customers ||--o{ customer_aquariums : "registered by shop"
  customers ||--o| customer_loyalty_accounts : has
  customer_loyalty_accounts ||--o{ loyalty_transactions : ledger
  users ||--o{ owned_aquariums : "customer app (ADR-008)"
  owned_aquariums ||--o{ aquarium_share_grants : "shared with"
  tenants ||--o{ aquarium_share_grants : receives
  pos_terminals ||--o{ cash_sessions : opens
  pos_terminals ||--o{ invoice_number_blocks : allocated
  cash_sessions ||--o{ sales : records
  cash_sessions ||--o{ cash_movements : has
  customers ||--o{ sales : buys
  sales ||--o{ sale_items : has
  sales ||--o{ payments : "paid by"
  sales ||--o{ refunds : refunded
  sale_items }o--o| product_variants : "one of"
  sale_items }o--o| livestock_batches : "one of"
  journal_entries ||--o{ journal_entry_lines : has
  accounts ||--o{ journal_entry_lines : posts
  expenses }o--|| expense_categories : in

  sales {
    uuid id PK
    uuid tenant_id FK
    uuid branch_id FK
    uuid terminal_id FK
    text invoice_number UK
    bigint subtotal
    bigint vat
    bigint discount
    bigint total
    char3 currency
    text status
    uuid client_uuid UK
  }
  sale_items {
    uuid id PK
    uuid sale_id FK
    uuid variant_id "nullable"
    uuid livestock_batch_id "nullable"
    uuid livestock_item_id "nullable"
    numeric quantity
    bigint unit_price
    bigint unit_cost
    text tax_class
  }
  payments {
    uuid id PK
    uuid sale_id FK
    text method "cash|card|gcash|maya|bank|credit"
    bigint amount
    text provider_ref
    text idempotency_key UK
  }
  invoice_number_blocks {
    uuid terminal_id FK
    bigint start
    bigint end
    text status
  }
  journal_entry_lines {
    uuid id PK
    uuid entry_id FK
    uuid account_id FK
    bigint debit
    bigint credit
    uuid branch_id
  }
  aquarium_share_grants {
    uuid aquarium_id FK
    uuid tenant_id FK
    text scope
    text status
    timestamptz revoked_at
  }
```

## 6. Services, commerce, IoT, AI (outline)

These domains are detailed when their phase starts. Their tables follow the spec's lists (spec §7):

- **Services:** built in Milestone 11a (see below).
- **E-commerce:** built in Milestone 11b (see below).
- **IoT:** sensing built in Milestone 12a and control in 12b (see below).
- **AI:** the foundation is built (see below); `ai_conversations`, `ai_messages` and `ai_tool_executions` come with the assistants.
- **Platform plumbing:** `outbox_events`, `idempotency_keys`, `feature_flags`, `support_access_grants`, `consents`.

## Built so far (as of Milestone 12b)

The diagrams above are the logical model. The tables that exist are in `packages/database/src/schema.ts` (200 tables, plus the partitioned `device_telemetry` defined in SQL; migrations 0000–0048). Differences from the diagrams so far:

- Subscriptions (Milestone 2): `entitlement_keys` (synced from code), `subscription_plans`, `plan_entitlements`, `tenant_subscriptions` (one per tenant), `tenant_entitlement_overrides` (add-ons and exceptions, with an optional end date). There are no separate `plan_features` or `plan_limits` tables: one `plan_entitlements` row per key holds either a flag or a limit.
- Platform staff: `platform_staff`, `platform_role_permissions`, `support_access_grants`.
- Catalog: `product_categories`, `products` (brand is a text column, no `brands` table yet), `product_variants`, `product_barcodes`, `variant_branch_prices`, `product_images`. Units of measure are a fixed list in code (`STOCK_UNITS`).
- Inventory (Milestone 3, ADR-021): `inventory_movements` (insert-only; written only by `app_post_movement()`), `inventory_balances` (on hand, value at weighted average cost, last cost, reorder level and quantity; `reserved` comes with POS in Milestone 4), `inventory_lot_balances`, `stock_lots` (lot code and expiry per variant; the diagram's `lot` and `expiry` columns on movements became this table), `document_sequences`, `stock_adjustments` (its lines are its movements), `stock_transfers` and `stock_transfer_lines`, `stock_counts` and `stock_count_lines`. Reorder levels sit on the balance per warehouse, not on the variant. Movements carry no idempotency key or `reverses_id`: the API's Idempotency-Key covers retries, and corrections are new documents.
- Procurement (Milestone 3): `suppliers`, `supplier_products` (one preferred supplier per variant), `purchase_orders` and `purchase_order_lines` (products only; livestock lines come with Milestone 6), `shipments` and `shipment_documents`, `goods_receipts`, `goods_receipt_lines` (received, rejected, condition, inspection notes, lot, landed cost, returned) and `goods_receipt_charges`, `supplier_invoices` (linked from `goods_receipts.invoice_id`), `purchase_returns` and `purchase_return_lines`. Dead-on-arrival counts on receipt lines come with livestock receiving.
- POS (Milestone 4a, ADR-022): `pos_settings` (registered name, TIN, VAT, senior/PWD rate, enabled payment methods, receipt footer), `pos_terminals` (branch, warehouse, BIR machine id, serial number, PTU), `pos_terminal_sequences` (per-terminal invoice, return and Z counters, written only by `app_pos_next()`), `cash_sessions` and `cash_movements`, `promotions`, `sales` (the diagram's `sale_items` is `sale_lines`; `payments` is `sale_payments`; `refunds` is `sale_returns` and `sale_return_lines`), `z_readings`. Invoice numbers are a bigint per terminal (`invoice_no`, unique with the terminal), not a text column; Offline sales (Milestone 4b, ADR-023) added `sales.client_uuid` (unique per tenant), `sold_at`, `offline` and `synced_by`, `pos_terminals.offline_enabled`, `pos_invoice_blocks` (the diagram's `invoice_number_blocks`; issued only by `app_pos_allocate_block()`), `pos_number_cancellations`, `pos_exceptions` (the reconciliation queue) and `e_journal_files` (one archived journal per Z reading and format). Payment methods are a fixed list in code with the enabled ones per tenant in `pos_settings`, not a `payment_methods` table. Sale lines reference variants only; the livestock batch column and its "exactly one of" check come with Milestone 6. Unit cost is not stored on the line: cost of goods sold is the line's ledger movements. The customer's name, TIN and address stay on the sale as printed.
- Customers (Milestone 5a, ADR-024): `customers` (credit limit, terms, hold and `price_list_id` on the customer), `customer_addresses`, `customer_balances` (points and account in one row, kept only by `app_post_points()` and `app_post_account()`; the diagram's `customer_loyalty_accounts` is this table), `loyalty_settings`, `loyalty_transactions` (insert-only, with `expires_at`), `customer_account_entries` (insert-only; credits name the debit they reduce), `customer_payments` and `customer_payment_allocations`, `price_lists` and `price_list_items` (tiers by minimum quantity). `sales` gained `customer_id`, `points_earned` and `points_redeemed`; `sale_lines` gained `price_list_id`; `sale_payments.method` takes `points` and `account` (the diagram's `credit`); `sale_returns` gained the points and account parts of the refund and the points taken back. `customer_aquariums` comes with aquarium care.
- Finance (Milestone 5b, ADR-025): `finance_settings` (the lock and the fiscal year start), `gl_accounts` (the diagram's `chart_of_accounts`; type and subtype, a `system_key` for the accounts postings use), `journal_entries` (source type, id and event, unique per source and event; `original_date` when moved out of a locked month) and `journal_entry_lines` (insert-only, with branch, customer and supplier), `expense_categories`, `expenses` (paid or a bill, with the receipt photo key), `supplier_payments`, `supplier_payment_allocations` and `supplier_payment_credits`. `purchase_returns` gained `supplier_invoice_id` (set when the receipt was already invoiced: the return is then a supplier credit). There is no `fiscal_periods` table: the lock is one date.
- Species knowledge (Milestone 6a, ADR-028): `knowledge_sources`, `species` (the working copy, ranges as min and max columns), `species_citations` (one row per fact group and source), `knowledge_versions` (insert-only published snapshots). The diagram's compatibility rules, diseases and care guides come later.
- Livestock (Milestone 6a, ADR-027): `livestock_settings` (mortality policy, default quarantine days), `quarantine_policies` (per species group), `tanks` (per warehouse; `tank_systems` is a `system_group` text for now), `species_listings`, `livestock_batches` (`LB-000001`; on hand and value are ledger caches), `livestock_positions` (batch and tank, tank nullable), `livestock_items` (individual animals), `livestock_movements` (insert-only; written only by `app_post_livestock()`), `livestock_mortalities` (`MOR-000001`, voidable once), `livestock_status_events` (insert-only). Accounts 1220 Livestock inventory and 5030 Livestock mortality losses are seeded per tenant. Purchase order and sale lines get livestock columns in Milestone 6b.
- AI foundation (Milestone 8a, ADR-032): `ai_settings` (the business switch), `ai_feature_settings` (platform switch, model and effort per feature; no `tenant_id`), `ai_requests` (insert-only; tenant null for platform work such as embedding global knowledge; replaces the diagram's `ai_model_usage`), `ai_feedback` (insert-only, one per person and request), `ai_proposals` (`AP-`; decided once), `knowledge_documents` (the diagram's `ai_knowledge_documents`; tenant null for global species documents) and `knowledge_chunks` (the diagram's `ai_document_chunks`: a generated `tsvector` and a `vector(1024)` from the pgvector extension), `ai_evaluations` (written by the owner role from CI). The `ai_credits` limit is a `plan_entitlements` row like the other limits.
- AI assistants (Milestone 9a, ADR-034): `ai_conversations` (owner-only RLS; optional tank, batch and species; `expires_at` 180 days after the last message) and `ai_messages` (append-only; question text, or the finalized answer with its sources, request and optional proposal). `ai_photos.message_id` links a photo to a question (a photo is used once, by an identification or a message).
- Customer app (Milestone 10a, ADR-036): customer-owned, no `tenant_id`, owner-only RLS: `customer_aquariums`, `customer_aquarium_equipment`, `customer_aquarium_inhabitants` (optional published species), `customer_water_tests` and `customer_water_readings`, `customer_maintenance_logs`, `customer_reminders`, `user_notifications`, `push_devices`. Shop side: `customer_app_settings` (the link code), `customer_shop_links`, `aquarium_share_grants` (the diagram's share grants), `aquarium_share_reads` (insert-only access log). Milestone 10b (ADR-037): `customer_crm_links` (shop link to one `customers` record, by the customer’s consent, with the member code), the owner-only `customer_ai_photos`, `customer_identifications`, `customer_ai_conversations` and `customer_ai_messages`; `customer_app_settings` gains `ai_enabled` and `ai_monthly_cap_credits`; `ai_requests` gains `channel` (`business` or `customer_app`).
- Aquarium services (Milestone 11a, ADR-038): `service_aquariums` (a customer's aquarium as shop data: address, optional published water profile, optional link to a `customer_aquariums` row the customer shares), `service_requests` (`SRQ-`; source `staff` or `customer_app` with the CRM link), `service_quotations` (`SQ-`) and `service_quotation_lines`, `service_contracts` (`SC-`; interval, visit time, per-visit lines or a monthly fee item; `scheduled_through` and `next_bill_on` are the worker's progress) and `service_contract_lines`, `service_jobs` (`JOB-`; the diagram's appointments; billing from a quotation, a contract or materials only; one job per contract visit date), `service_job_technicians` (the diagram's technician assignments; one lead), `service_job_readings` (judged against the profile's range when recorded), `service_job_photos` (the diagram's service photos; once per client UUID), `service_job_materials` (posted, shortfall or written off; its stock leaves as `service_use` movements with source `service_job`), `service_work_records` (every synced record, once per client UUID), `service_sync_issues` (conflicts and stock shortfalls for the office), `service_reports` (`SR-`; a frozen snapshot), `service_bills` (`SB-`; the diagram's service invoices: open, charged by a sale, or cancelled) and `service_bill_lines`. `sale_lines` gained `service_bill_line_id` (the third kind of stock source: none, as materials left stock at the job). The service catalog is the product catalog's service items.
- Commerce (Milestone 11b, ADR-039): `storefront_settings` (one per tenant: slug, hold times, gateway keys encrypted, webhook), `storefront_branches` (online branches and their fulfilments), `storefront_items` (published products and listings; the diagram's `storefront_products`), `delivery_zones` (the diagram's `shipping_rules`: per branch, delivery or courier, postal codes, fee, free-over amount, livestock allowed, blocked listings), `orders` (`ORD-`; status, payment mode, hold time), `order_items` (exactly one of a variant or a listing), `order_payments` (the diagram's `online_payments`: one per PayMongo checkout, with refund and `refund_due`), `order_events` (insert-only; the diagram's `delivery_tracking`). There is no `shopping_carts` table (the cart lives in the browser) and no `shipments` table for orders (dispatch and delivery are order statuses). `sale_lines` gained `order_item_id`, and `sale_payments.method` takes `online` (account 1105 Online payments receivable).
- Wholesale and app ordering (Milestone 11c, ADR-040): `wholesale_buyers` (tenant, wholesale customer, invited email, the accepting user, status invited, active, declined or revoked, token hash, expiry; one open invitation per customer and email, one active business per user and shop). `orders` gained `channel` (web or app), `wholesale_buyer_id`, `confirmed_at` and `confirmed_by`, the status `submitted` and the payment mode `account`; `order_items` gained `ordered_quantity` (what was asked when the shop confirmed less). `user_notifications` gained `pushed_at`.
- IoT sensing (Milestone 12a, ADR-041): `iot_settings` (alert confirmation per tenant), `devices` (kind, transport, status, current tank and `assigned_at`, reported online state, firmware, last status and last fault), `device_credentials` (one active per device; the hash is not readable by the application role), `device_assignments` (tank history; readings are filed by measurement time), `device_calibrations` (insert-only offsets with a due date), `tank_sensor_limits` (equipment limits per tank), `device_telemetry` (partitioned by month as `device_telemetry_pYYYYMM`, created only in custom SQL, not in `schema.ts`; key device, metric, time; the value after calibration and the raw value and unit, the tank, the evaluation and range used), `device_telemetry_hourly` and `device_telemetry_daily` (rollups by UTC hour and branch-local date), `device_alerts` (threshold, leak or no data; one active per tank, metric and kind; open, acknowledged, resolved; cleared when the condition ends). The diagram's `tank_alerts` is `device_alerts`.
- IoT control (Milestone 12b, ADR-042): `device_outputs` (light, feeder or pump; the device's key; limits per kind as CHECK constraints; the reported state and override), `device_commands` (kind, params, source person or automation with its rule and alert, status moving forward only, reason, result, sent and finished times, expiry; no deletes), `device_configs` (insert-only schedule versions, each carried by a `config.apply` command; `devices.config_applied_version` is what the device runs), `automation_rules` (one per tank and kind; only `leak_pumps_off`), `firmware_approvals` (one per tenant, manufacturer and model, case-insensitive), `device_firmware` (insert-only history of reported versions).
