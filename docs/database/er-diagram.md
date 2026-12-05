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

No `tenant_id` except `species_listings`, which is the tenant's sellable view of a species (ADR-009).

```mermaid
erDiagram
  species ||--o{ species_names : "common names, synonyms"
  taxa ||--o{ species : classifies
  species ||--o{ species_profiles : "versioned"
  species_profiles ||--o{ species_water_parameters : ranges
  species_profiles ||--o{ species_diet : diet
  species ||--o{ species_compatibility : "pair rules"
  species ||--o{ species_diseases : susceptible
  diseases ||--o{ species_diseases : affects
  species ||--o{ care_guides : has
  knowledge_sources ||--o{ knowledge_citations : cited
  knowledge_versions ||--o{ species_profiles : publishes
  species ||--o{ species_listings : "listed by tenants"

  taxa {
    uuid id PK
    text rank
    text scientific_name
    uuid parent_id
    text external_ref
  }
  species {
    uuid id PK
    uuid taxon_id FK
    text scientific_name
    text water_type "freshwater|brackish|marine"
    text category "fish|shrimp|snail|crab|plant|coral|other"
    text legal_notes
  }
  species_profiles {
    uuid id PK
    uuid species_id FK
    uuid version_id FK
    text temperament
    numeric adult_size_cm
    int min_tank_litres
    text status
  }
  species_water_parameters {
    uuid profile_id FK
    text parameter
    numeric min
    numeric max
    text unit
    uuid source_id
  }
  species_compatibility {
    uuid species_a FK
    uuid species_b FK
    text verdict
    text reason
    uuid source_id
  }
  knowledge_sources {
    uuid id PK
    text kind
    text title
    text url
    text licence
  }
  species_listings {
    uuid id PK
    uuid tenant_id FK
    uuid species_id FK
    text display_name
    text size_grade
    bigint price
    text stock_unit
  }
```

## 4. Livestock, tanks, health and breeding

```mermaid
erDiagram
  species_listings ||--o{ livestock_batches : "stocked as"
  livestock_batches ||--o{ livestock_batch_positions : "is in"
  tanks ||--o{ livestock_batch_positions : holds
  livestock_batches ||--o{ livestock_movements : moves
  livestock_batches ||--o{ livestock_items : "individuals (optional)"
  livestock_batches ||--o{ livestock_status_events : status
  livestock_batches ||--o{ livestock_mortality : loses
  livestock_mortality ||--|| livestock_movements : posts
  livestock_batches ||--o{ livestock_quarantine : quarantined
  livestock_batches ||--o{ livestock_health_records : health
  livestock_batches ||--o{ livestock_photos : photos
  branches ||--o{ tanks : has
  tank_systems ||--o{ tanks : "shared water"
  tanks ||--o{ water_parameter_readings : readings
  tanks ||--o{ tank_maintenance : maintained
  tanks ||--o{ tank_equipment : equipped
  tanks ||--o{ tank_alerts : alerts
  breeding_pairs ||--o{ breeding_events : spawns
  breeding_events ||--o{ fry_batches : produces
  fry_batches ||--o{ breeding_stage_events : stages
  fry_batches ||--o{ growth_records : grows
  fry_batches ||--o| livestock_batches : "released as"

  livestock_batches {
    uuid id PK
    uuid tenant_id FK
    uuid branch_id FK
    uuid species_listing_id FK
    text batch_number
    text origin "purchased|bred|transferred"
    uuid supplier_id
    uuid source_fry_batch_id
    date acquired_on
    int quantity_received
    bigint acquisition_cost
    bigint unit_cost
    text status
  }
  livestock_batch_positions {
    uuid tenant_id FK
    uuid batch_id FK
    uuid tank_id FK
    int on_hand
    int reserved
  }
  livestock_movements {
    uuid id PK
    uuid tenant_id FK
    uuid batch_id FK
    uuid tank_id FK
    text type "receipt|sale|mortality|transfer_in|transfer_out|adjustment|return|release"
    int quantity
    bigint unit_cost
    text source_type
    uuid source_id
    uuid reverses_id
    text idempotency_key UK
  }
  livestock_mortality {
    uuid id PK
    uuid tenant_id FK
    uuid batch_id FK
    uuid tank_id FK
    int quantity
    date occurred_on
    text suspected_cause
    text observations
    uuid recorded_by
    bigint cost_impact
  }
  livestock_items {
    uuid id PK
    uuid tenant_id FK
    uuid batch_id FK
    text tag
    uuid sire_id
    uuid dam_id
    text status
  }
  tanks {
    uuid id PK
    uuid tenant_id FK
    uuid branch_id FK
    uuid customer_aquarium_id "nullable"
    text code
    numeric volume_litres
    text water_type
    text purpose "display|quarantine|breeding|holding|customer"
  }
  water_parameter_readings {
    uuid id PK
    uuid tenant_id FK
    uuid tank_id FK
    text parameter
    numeric value
    text unit
    text method
    text source "manual|service|device"
    uuid device_id
    timestamptz measured_at
  }
  fry_batches {
    uuid id PK
    uuid tenant_id FK
    uuid breeding_event_id FK
    text stage
    int count
    bigint accumulated_cost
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

- **Services:** `service_catalog`, `service_requests`, `service_quotations`, `service_contracts`, `service_appointments`, `technician_assignments`, `service_reports`, `service_photos`, `service_invoices`.
- **E-commerce:** `storefronts`, `storefront_products`, `shopping_carts`, `orders`, `order_items` (same one-stock-source rule as `sale_items`), `shipments`, `delivery_tracking`, `online_payments`, `shipping_rules` (species and location restrictions).
- **IoT:** `devices`, `device_credentials`, `device_assignments`, `device_telemetry` (partitioned by month), `device_telemetry_hourly`, `device_alerts`, `device_commands`, `device_firmware`, `device_calibrations`.
- **AI:** `ai_conversations`, `ai_messages`, `ai_requests`, `ai_tool_executions`, `ai_proposals`, `ai_feedback`, `ai_knowledge_documents`, `ai_document_chunks` (pgvector), `ai_evaluations`, `ai_model_usage`.
- **Platform plumbing:** `outbox_events`, `idempotency_keys`, `feature_flags`, `support_access_grants`, `consents`.

## Built so far (as of Milestone 5a)

The diagrams above are the logical model. The tables that exist are in `packages/database/src/schema.ts` (91 tables, migrations 0000–0017). Differences from the diagrams so far:

- Subscriptions (Milestone 2): `entitlement_keys` (synced from code), `subscription_plans`, `plan_entitlements`, `tenant_subscriptions` (one per tenant), `tenant_entitlement_overrides` (add-ons and exceptions, with an optional end date). There are no separate `plan_features` or `plan_limits` tables: one `plan_entitlements` row per key holds either a flag or a limit.
- Platform staff: `platform_staff`, `platform_role_permissions`, `support_access_grants`.
- Catalog: `product_categories`, `products` (brand is a text column, no `brands` table yet), `product_variants`, `product_barcodes`, `variant_branch_prices`, `product_images`. Units of measure are a fixed list in code (`STOCK_UNITS`).
- Inventory (Milestone 3, ADR-021): `inventory_movements` (insert-only; written only by `app_post_movement()`), `inventory_balances` (on hand, value at weighted average cost, last cost, reorder level and quantity; `reserved` comes with POS in Milestone 4), `inventory_lot_balances`, `stock_lots` (lot code and expiry per variant; the diagram's `lot` and `expiry` columns on movements became this table), `document_sequences`, `stock_adjustments` (its lines are its movements), `stock_transfers` and `stock_transfer_lines`, `stock_counts` and `stock_count_lines`. Reorder levels sit on the balance per warehouse, not on the variant. Movements carry no idempotency key or `reverses_id`: the API's Idempotency-Key covers retries, and corrections are new documents.
- Procurement (Milestone 3): `suppliers`, `supplier_products` (one preferred supplier per variant), `purchase_orders` and `purchase_order_lines` (products only; livestock lines come with Milestone 6), `shipments` and `shipment_documents`, `goods_receipts`, `goods_receipt_lines` (received, rejected, condition, inspection notes, lot, landed cost, returned) and `goods_receipt_charges`, `supplier_invoices` (linked from `goods_receipts.invoice_id`), `purchase_returns` and `purchase_return_lines`. Dead-on-arrival counts on receipt lines come with livestock receiving.
- POS (Milestone 4a, ADR-022): `pos_settings` (registered name, TIN, VAT, senior/PWD rate, enabled payment methods, receipt footer), `pos_terminals` (branch, warehouse, BIR machine id, serial number, PTU), `pos_terminal_sequences` (per-terminal invoice, return and Z counters, written only by `app_pos_next()`), `cash_sessions` and `cash_movements`, `promotions`, `sales` (the diagram's `sale_items` is `sale_lines`; `payments` is `sale_payments`; `refunds` is `sale_returns` and `sale_return_lines`), `z_readings`. Invoice numbers are a bigint per terminal (`invoice_no`, unique with the terminal), not a text column; Offline sales (Milestone 4b, ADR-023) added `sales.client_uuid` (unique per tenant), `sold_at`, `offline` and `synced_by`, `pos_terminals.offline_enabled`, `pos_invoice_blocks` (the diagram's `invoice_number_blocks`; issued only by `app_pos_allocate_block()`), `pos_number_cancellations`, `pos_exceptions` (the reconciliation queue) and `e_journal_files` (one archived journal per Z reading and format). Payment methods are a fixed list in code with the enabled ones per tenant in `pos_settings`, not a `payment_methods` table. Sale lines reference variants only; the livestock batch column and its "exactly one of" check come with Milestone 6. Unit cost is not stored on the line: cost of goods sold is the line's ledger movements. The customer's name, TIN and address stay on the sale as printed.
- Customers (Milestone 5a, ADR-024): `customers` (credit limit, terms, hold and `price_list_id` on the customer), `customer_addresses`, `customer_balances` (points and account in one row, kept only by `app_post_points()` and `app_post_account()`; the diagram's `customer_loyalty_accounts` is this table), `loyalty_settings`, `loyalty_transactions` (insert-only, with `expires_at`), `customer_account_entries` (insert-only; credits name the debit they reduce), `customer_payments` and `customer_payment_allocations`, `price_lists` and `price_list_items` (tiers by minimum quantity). `sales` gained `customer_id`, `points_earned` and `points_redeemed`; `sale_lines` gained `price_list_id`; `sale_payments.method` takes `points` and `account` (the diagram's `credit`); `sale_returns` gained the points and account parts of the refund and the points taken back. `customer_aquariums` comes with aquarium care.
- Finance (Milestone 5b, ADR-025): `finance_settings` (the lock and the fiscal year start), `gl_accounts` (the diagram's `chart_of_accounts`; type and subtype, a `system_key` for the accounts postings use), `journal_entries` (source type, id and event, unique per source and event; `original_date` when moved out of a locked month) and `journal_entry_lines` (insert-only, with branch, customer and supplier), `expense_categories`, `expenses` (paid or a bill, with the receipt photo key), `supplier_payments`, `supplier_payment_allocations` and `supplier_payment_credits`. `purchase_returns` gained `supplier_invoice_id` (set when the receipt was already invoiced: the return is then a supplier credit). There is no `fiscal_periods` table: the lock is one date.

