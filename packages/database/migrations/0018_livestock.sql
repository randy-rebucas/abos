CREATE TABLE "knowledge_sources" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"title" text NOT NULL,
	"publisher" text,
	"url" text,
	"licence" text,
	"notes" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge_versions" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"data" jsonb NOT NULL,
	"note" text,
	"published_by" uuid,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_versions_key" UNIQUE("entity_type","entity_id","version"),
	CONSTRAINT "knowledge_versions_entity_check" CHECK ("knowledge_versions"."entity_type" in ('species')),
	CONSTRAINT "knowledge_versions_version_check" CHECK ("knowledge_versions"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "livestock_batches" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"listing_id" uuid NOT NULL,
	"species_id" uuid,
	"warehouse_id" uuid NOT NULL,
	"origin" text NOT NULL,
	"supplier_id" uuid,
	"source_note" text,
	"acquired_on" date NOT NULL,
	"quantity_received" integer NOT NULL,
	"acquisition_cost" bigint NOT NULL,
	"on_hand" integer DEFAULT 0 NOT NULL,
	"value" bigint DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"quarantine_until" date,
	"notes" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "livestock_batches_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "livestock_batches_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "livestock_batches_origin_check" CHECK ("livestock_batches"."origin" in ('opening','purchase','bred','other')),
	CONSTRAINT "livestock_batches_status_check" CHECK ("livestock_batches"."status" in ('quarantine','saleable','on_hold','sick','depleted')
        and ("livestock_batches"."status" <> 'quarantine' or "livestock_batches"."quarantine_until" is not null)),
	CONSTRAINT "livestock_batches_amounts_check" CHECK ("livestock_batches"."quantity_received" > 0 and "livestock_batches"."acquisition_cost" >= 0 and "livestock_batches"."on_hand" >= 0
        and "livestock_batches"."value" >= 0 and ("livestock_batches"."on_hand" > 0 or "livestock_batches"."value" = 0))
);
--> statement-breakpoint
CREATE TABLE "livestock_items" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"tag" text NOT NULL,
	"name" text,
	"sex" text DEFAULT 'unknown' NOT NULL,
	"hatched_on" date,
	"sire_id" uuid,
	"dam_id" uuid,
	"tank_id" uuid,
	"status" text DEFAULT 'alive' NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "livestock_items_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "livestock_items_tenant_tag_key" UNIQUE("tenant_id","tag"),
	CONSTRAINT "livestock_items_sex_check" CHECK ("livestock_items"."sex" in ('male','female','unknown')),
	CONSTRAINT "livestock_items_status_check" CHECK ("livestock_items"."status" in ('alive','dead','sold')),
	CONSTRAINT "livestock_items_parents_check" CHECK ("livestock_items"."sire_id" is distinct from "livestock_items"."id" and "livestock_items"."dam_id" is distinct from "livestock_items"."id"
        and ("livestock_items"."sire_id" is null or "livestock_items"."sire_id" is distinct from "livestock_items"."dam_id"))
);
--> statement-breakpoint
CREATE TABLE "livestock_mortalities" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"batch_id" uuid NOT NULL,
	"tank_id" uuid,
	"item_id" uuid,
	"quantity" integer NOT NULL,
	"occurred_on" date NOT NULL,
	"cause" text NOT NULL,
	"observations" text,
	"policy" text NOT NULL,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	CONSTRAINT "livestock_mortalities_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "livestock_mortalities_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "livestock_mortalities_quantity_check" CHECK ("livestock_mortalities"."quantity" > 0),
	CONSTRAINT "livestock_mortalities_cause_check" CHECK ("livestock_mortalities"."cause" in ('unknown','disease','parasites','water_quality','transport_stress','aggression','jumped_out','old_age','handling','other')),
	CONSTRAINT "livestock_mortalities_policy_check" CHECK ("livestock_mortalities"."policy" in ('expense','absorb')),
	CONSTRAINT "livestock_mortalities_void_check" CHECK (("livestock_mortalities"."voided_at" is null) = ("livestock_mortalities"."void_reason" is null))
);
--> statement-breakpoint
CREATE TABLE "livestock_movements" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"tank_id" uuid,
	"item_id" uuid,
	"type" text NOT NULL,
	"quantity" integer NOT NULL,
	"value" bigint NOT NULL,
	"unit_cost" bigint NOT NULL,
	"on_hand_after" integer NOT NULL,
	"value_after" bigint NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"actor_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "livestock_movements_type_check" CHECK ("livestock_movements"."type" in ('opening','mortality','mortality_void')),
	CONSTRAINT "livestock_movements_source_check" CHECK ("livestock_movements"."source_type" in ('livestock_batch','livestock_mortality')),
	CONSTRAINT "livestock_movements_sign_check" CHECK ("livestock_movements"."quantity" <> 0 and ("livestock_movements"."value" = 0 or sign("livestock_movements"."value") = sign("livestock_movements"."quantity"))
        and ("livestock_movements"."type" not in ('opening','mortality_void') or "livestock_movements"."quantity" > 0)
        and ("livestock_movements"."type" not in ('mortality') or "livestock_movements"."quantity" < 0)
        and "livestock_movements"."unit_cost" >= 0 and "livestock_movements"."on_hand_after" >= 0 and "livestock_movements"."value_after" >= 0)
);
--> statement-breakpoint
CREATE TABLE "livestock_positions" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"tank_id" uuid,
	"on_hand" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "livestock_positions_key" UNIQUE NULLS NOT DISTINCT("batch_id","tank_id"),
	CONSTRAINT "livestock_positions_on_hand_check" CHECK ("livestock_positions"."on_hand" >= 0)
);
--> statement-breakpoint
CREATE TABLE "livestock_settings" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"mortality_policy" text DEFAULT 'expense' NOT NULL,
	"default_quarantine_days" integer DEFAULT 14 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "livestock_settings_policy_check" CHECK ("livestock_settings"."mortality_policy" in ('expense','absorb')),
	CONSTRAINT "livestock_settings_days_check" CHECK ("livestock_settings"."default_quarantine_days" between 1 and 180)
);
--> statement-breakpoint
CREATE TABLE "livestock_status_events" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"reason" text,
	"early_release" boolean DEFAULT false NOT NULL,
	"quarantine_until" date,
	"actor_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "livestock_status_events_status_check" CHECK ("livestock_status_events"."to_status" in ('quarantine','saleable','on_hold','sick','depleted')
        and ("livestock_status_events"."from_status" is null or "livestock_status_events"."from_status" in ('quarantine','saleable','on_hold','sick','depleted')))
);
--> statement-breakpoint
CREATE TABLE "quarantine_policies" (
	"tenant_id" uuid NOT NULL,
	"species_group" text NOT NULL,
	"quarantine_days" integer,
	"waived" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quarantine_policies_tenant_id_species_group_pk" PRIMARY KEY("tenant_id","species_group"),
	CONSTRAINT "quarantine_policies_group_check" CHECK ("quarantine_policies"."species_group" in ('freshwater_fish','brackish_fish','marine_fish','shrimp','snail','crab','other_invertebrate','aquatic_plant','coral','other')),
	CONSTRAINT "quarantine_policies_days_check" CHECK ("quarantine_policies"."quarantine_days" is null or "quarantine_policies"."quarantine_days" between 1 and 180)
);
--> statement-breakpoint
CREATE TABLE "species" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"scientific_name" text NOT NULL,
	"common_names" text[] DEFAULT '{}'::text[] NOT NULL,
	"species_group" text NOT NULL,
	"order_name" text,
	"family" text,
	"water_type" text,
	"temperature_min" numeric(4, 1),
	"temperature_max" numeric(4, 1),
	"ph_min" numeric(3, 1),
	"ph_max" numeric(3, 1),
	"hardness_min" numeric(4, 1),
	"hardness_max" numeric(4, 1),
	"salinity_min" numeric(5, 3),
	"salinity_max" numeric(5, 3),
	"diet" text,
	"diet_notes" text,
	"temperament" text,
	"adult_size_cm" numeric(6, 1),
	"min_tank_liters" integer,
	"care_level" text,
	"min_group_size" integer,
	"reef_safe" boolean,
	"compatibility_notes" text,
	"legal_notes" text,
	"cites_appendix" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"published_version" integer,
	"unpublished_changes" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "species_group_check" CHECK ("species"."species_group" in ('freshwater_fish','brackish_fish','marine_fish','shrimp','snail','crab','other_invertebrate','aquatic_plant','coral','other')),
	CONSTRAINT "species_water_type_check" CHECK ("species"."water_type" is null or "species"."water_type" in ('freshwater','brackish','marine')),
	CONSTRAINT "species_enums_check" CHECK (("species"."temperament" is null or "species"."temperament" in ('peaceful','semi_aggressive','aggressive'))
        and ("species"."care_level" is null or "species"."care_level" in ('easy','moderate','difficult','expert'))
        and ("species"."diet" is null or "species"."diet" in ('herbivore','omnivore','carnivore','planktivore','detritivore','photosynthetic'))
        and ("species"."cites_appendix" is null or "species"."cites_appendix" in ('I','II','III'))),
	CONSTRAINT "species_ranges_check" CHECK (("species"."temperature_min" is null) = ("species"."temperature_max" is null) and "species"."temperature_min" <= "species"."temperature_max"
        and ("species"."ph_min" is null) = ("species"."ph_max" is null) and "species"."ph_min" <= "species"."ph_max"
        and ("species"."hardness_min" is null) = ("species"."hardness_max" is null) and "species"."hardness_min" <= "species"."hardness_max"
        and ("species"."salinity_min" is null) = ("species"."salinity_max" is null) and "species"."salinity_min" <= "species"."salinity_max"),
	CONSTRAINT "species_status_check" CHECK ("species"."status" in ('draft','published','archived')),
	CONSTRAINT "species_published_check" CHECK (("species"."status" = 'draft' or "species"."published_version" is not null) and coalesce("species"."published_version", 1) >= 1)
);
--> statement-breakpoint
CREATE TABLE "species_citations" (
	"species_id" uuid NOT NULL,
	"fact" text NOT NULL,
	"source_id" uuid NOT NULL,
	"note" text,
	CONSTRAINT "species_citations_species_id_fact_source_id_pk" PRIMARY KEY("species_id","fact","source_id"),
	CONSTRAINT "species_citations_fact_check" CHECK ("species_citations"."fact" in ('taxonomy','water_type','temperature','ph','hardness','salinity','diet','temperament',
        'adult_size','min_tank','care_level','group_size','reef_safe','compatibility','legal'))
);
--> statement-breakpoint
CREATE TABLE "species_listings" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"species_id" uuid,
	"scientific_name" text,
	"species_group" text NOT NULL,
	"size_grade" text,
	"price" bigint NOT NULL,
	"tax_class" text DEFAULT 'vat' NOT NULL,
	"individual_tracking" boolean DEFAULT false NOT NULL,
	"description" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "species_listings_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "species_listings_tenant_code_key" UNIQUE("tenant_id","code"),
	CONSTRAINT "species_listings_group_check" CHECK ("species_listings"."species_group" in ('freshwater_fish','brackish_fish','marine_fish','shrimp','snail','crab','other_invertebrate','aquatic_plant','coral','other')),
	CONSTRAINT "species_listings_name_check" CHECK ("species_listings"."species_id" is null or "species_listings"."scientific_name" is null),
	CONSTRAINT "species_listings_price_check" CHECK ("species_listings"."price" >= 0),
	CONSTRAINT "species_listings_tax_check" CHECK ("species_listings"."tax_class" in ('vat','vat_exempt','zero_rated')),
	CONSTRAINT "species_listings_status_check" CHECK ("species_listings"."status" in ('active','archived'))
);
--> statement-breakpoint
CREATE TABLE "tanks" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"purpose" text DEFAULT 'display' NOT NULL,
	"water_type" text NOT NULL,
	"volume_liters" numeric(10, 1),
	"length_cm" numeric(7, 1),
	"width_cm" numeric(7, 1),
	"height_cm" numeric(7, 1),
	"system_group" text,
	"status" text DEFAULT 'active' NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tanks_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "tanks_tenant_code_key" UNIQUE("tenant_id","code"),
	CONSTRAINT "tanks_purpose_check" CHECK ("tanks"."purpose" in ('display','quarantine','holding','hospital','breeding','grow_out','other')),
	CONSTRAINT "tanks_water_type_check" CHECK ("tanks"."water_type" in ('freshwater','brackish','marine')),
	CONSTRAINT "tanks_status_check" CHECK ("tanks"."status" in ('active','retired'))
);
--> statement-breakpoint
ALTER TABLE "journal_entries" DROP CONSTRAINT "journal_entries_source_check";--> statement-breakpoint
ALTER TABLE "platform_staff" DROP CONSTRAINT "platform_staff_role_check";--> statement-breakpoint
ALTER TABLE "knowledge_sources" ADD CONSTRAINT "knowledge_sources_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_versions" ADD CONSTRAINT "knowledge_versions_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_batches" ADD CONSTRAINT "livestock_batches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_batches" ADD CONSTRAINT "livestock_batches_species_id_species_id_fk" FOREIGN KEY ("species_id") REFERENCES "public"."species"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_batches" ADD CONSTRAINT "livestock_batches_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_batches" ADD CONSTRAINT "livestock_batches_listing_fk" FOREIGN KEY ("tenant_id","listing_id") REFERENCES "public"."species_listings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_batches" ADD CONSTRAINT "livestock_batches_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouses"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_batches" ADD CONSTRAINT "livestock_batches_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_items" ADD CONSTRAINT "livestock_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_items" ADD CONSTRAINT "livestock_items_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."livestock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_items" ADD CONSTRAINT "livestock_items_sire_fk" FOREIGN KEY ("tenant_id","sire_id") REFERENCES "public"."livestock_items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_items" ADD CONSTRAINT "livestock_items_dam_fk" FOREIGN KEY ("tenant_id","dam_id") REFERENCES "public"."livestock_items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_items" ADD CONSTRAINT "livestock_items_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_mortalities" ADD CONSTRAINT "livestock_mortalities_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_mortalities" ADD CONSTRAINT "livestock_mortalities_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_mortalities" ADD CONSTRAINT "livestock_mortalities_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_mortalities" ADD CONSTRAINT "livestock_mortalities_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."livestock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_mortalities" ADD CONSTRAINT "livestock_mortalities_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_mortalities" ADD CONSTRAINT "livestock_mortalities_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."livestock_items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_movements" ADD CONSTRAINT "livestock_movements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_movements" ADD CONSTRAINT "livestock_movements_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_movements" ADD CONSTRAINT "livestock_movements_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."livestock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_movements" ADD CONSTRAINT "livestock_movements_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_movements" ADD CONSTRAINT "livestock_movements_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."livestock_items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_positions" ADD CONSTRAINT "livestock_positions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_positions" ADD CONSTRAINT "livestock_positions_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."livestock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_positions" ADD CONSTRAINT "livestock_positions_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_settings" ADD CONSTRAINT "livestock_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_status_events" ADD CONSTRAINT "livestock_status_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_status_events" ADD CONSTRAINT "livestock_status_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_status_events" ADD CONSTRAINT "livestock_status_events_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."livestock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quarantine_policies" ADD CONSTRAINT "quarantine_policies_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "species" ADD CONSTRAINT "species_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "species" ADD CONSTRAINT "species_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "species_citations" ADD CONSTRAINT "species_citations_species_id_species_id_fk" FOREIGN KEY ("species_id") REFERENCES "public"."species"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "species_citations" ADD CONSTRAINT "species_citations_source_id_knowledge_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."knowledge_sources"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "species_listings" ADD CONSTRAINT "species_listings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "species_listings" ADD CONSTRAINT "species_listings_species_id_species_id_fk" FOREIGN KEY ("species_id") REFERENCES "public"."species"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tanks" ADD CONSTRAINT "tanks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tanks" ADD CONSTRAINT "tanks_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouses"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "livestock_batches_listing_idx" ON "livestock_batches" USING btree ("tenant_id","listing_id","status");--> statement-breakpoint
CREATE INDEX "livestock_batches_warehouse_idx" ON "livestock_batches" USING btree ("tenant_id","warehouse_id","id");--> statement-breakpoint
CREATE INDEX "livestock_items_batch_idx" ON "livestock_items" USING btree ("tenant_id","batch_id");--> statement-breakpoint
CREATE INDEX "livestock_mortalities_batch_idx" ON "livestock_mortalities" USING btree ("tenant_id","batch_id");--> statement-breakpoint
CREATE INDEX "livestock_mortalities_date_idx" ON "livestock_mortalities" USING btree ("tenant_id","occurred_on");--> statement-breakpoint
CREATE INDEX "livestock_movements_batch_idx" ON "livestock_movements" USING btree ("tenant_id","batch_id","id");--> statement-breakpoint
CREATE INDEX "livestock_movements_source_idx" ON "livestock_movements" USING btree ("tenant_id","source_id");--> statement-breakpoint
CREATE INDEX "livestock_positions_tank_idx" ON "livestock_positions" USING btree ("tenant_id","tank_id");--> statement-breakpoint
CREATE INDEX "livestock_status_events_batch_idx" ON "livestock_status_events" USING btree ("tenant_id","batch_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "species_scientific_name_key" ON "species" USING btree (lower("scientific_name"));--> statement-breakpoint
CREATE INDEX "species_status_idx" ON "species" USING btree ("status","species_group");--> statement-breakpoint
CREATE INDEX "species_citations_source_idx" ON "species_citations" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "species_listings_species_idx" ON "species_listings" USING btree ("tenant_id","species_id");--> statement-breakpoint
CREATE INDEX "tanks_warehouse_idx" ON "tanks" USING btree ("tenant_id","warehouse_id");--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_source_check" CHECK ("journal_entries"."source_type" in ('manual','sale','sale_return','cash_session','pos_exception','customer_payment',
        'customer_account_entry','loyalty_transaction','stock_adjustment','stock_count','stock_transfer','goods_receipt',
        'purchase_return','supplier_invoice','supplier_payment','expense','livestock_batch','livestock_mortality')
        and (("journal_entries"."source_type" = 'manual') = ("journal_entries"."source_id" is null)));--> statement-breakpoint
ALTER TABLE "platform_staff" ADD CONSTRAINT "platform_staff_role_check" CHECK ("platform_staff"."role" in ('platform_admin', 'support', 'billing', 'knowledge'));