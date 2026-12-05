CREATE TABLE "breeding_events" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"pair_id" uuid NOT NULL,
	"spawned_on" date NOT NULL,
	"kind" text NOT NULL,
	"count" integer NOT NULL,
	"tank_id" uuid,
	"notes" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "breeding_events_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "breeding_events_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "breeding_events_check" CHECK ("breeding_events"."kind" in ('eggs','live_birth') and "breeding_events"."count" > 0)
);
--> statement-breakpoint
CREATE TABLE "breeding_pair_parents" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"pair_id" uuid NOT NULL,
	"role" text NOT NULL,
	"batch_id" uuid NOT NULL,
	"item_id" uuid,
	CONSTRAINT "breeding_pair_parents_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "breeding_pair_parents_role_check" CHECK ("breeding_pair_parents"."role" in ('sire','dam','group'))
);
--> statement-breakpoint
CREATE TABLE "breeding_pairs" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"name" text,
	"kind" text NOT NULL,
	"listing_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"tank_id" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"notes" text,
	"retired_at" timestamp with time zone,
	"retired_by" uuid,
	"retire_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "breeding_pairs_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "breeding_pairs_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "breeding_pairs_kind_check" CHECK ("breeding_pairs"."kind" in ('pair','group')),
	CONSTRAINT "breeding_pairs_status_check" CHECK (("breeding_pairs"."status" = 'active' and "breeding_pairs"."retired_at" is null) or ("breeding_pairs"."status" = 'retired' and "breeding_pairs"."retired_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "broodstock_assignments" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"from_batch_id" uuid NOT NULL,
	"to_batch_id" uuid NOT NULL,
	"from_tank_id" uuid,
	"to_tank_id" uuid,
	"quantity" integer NOT NULL,
	"item_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "broodstock_assignments_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "broodstock_assignments_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "broodstock_assignments_to_key" UNIQUE("tenant_id","to_batch_id"),
	CONSTRAINT "broodstock_assignments_check" CHECK ("broodstock_assignments"."quantity" > 0 and "broodstock_assignments"."from_batch_id" <> "broodstock_assignments"."to_batch_id"
        and (cardinality("broodstock_assignments"."item_ids") = 0 or cardinality("broodstock_assignments"."item_ids") = "broodstock_assignments"."quantity"))
);
--> statement-breakpoint
CREATE TABLE "fry_batch_entries" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"fry_batch_id" uuid NOT NULL,
	"type" text NOT NULL,
	"quantity" integer NOT NULL,
	"value" bigint NOT NULL,
	"count_after" integer NOT NULL,
	"value_after" bigint NOT NULL,
	"stage_after" text NOT NULL,
	"tank_id" uuid,
	"source_type" text,
	"source_id" uuid,
	"note" text,
	"occurred_on" date NOT NULL,
	"actor_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fry_batch_entries_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "fry_batch_entries_type_check" CHECK ("fry_batch_entries"."type" in ('start','hatch','stage','loss','recount','transfer','feed_cost','direct_cost',
        'direct_cost_void','treatment_cost','release','write_off')),
	CONSTRAINT "fry_batch_entries_sign_check" CHECK ((("fry_batch_entries"."type" = 'start' and "fry_batch_entries"."quantity" > 0 and "fry_batch_entries"."value" = 0)
          or ("fry_batch_entries"."type" = 'hatch' and "fry_batch_entries"."quantity" <= 0 and "fry_batch_entries"."value" = 0)
          or ("fry_batch_entries"."type" in ('stage','transfer') and "fry_batch_entries"."quantity" = 0 and "fry_batch_entries"."value" = 0)
          or ("fry_batch_entries"."type" = 'loss' and "fry_batch_entries"."quantity" < 0 and "fry_batch_entries"."value" = 0)
          or ("fry_batch_entries"."type" = 'recount' and "fry_batch_entries"."quantity" <> 0 and "fry_batch_entries"."value" = 0)
          or ("fry_batch_entries"."type" in ('feed_cost','direct_cost','treatment_cost') and "fry_batch_entries"."quantity" = 0 and "fry_batch_entries"."value" > 0)
          or ("fry_batch_entries"."type" in ('direct_cost_void','write_off') and "fry_batch_entries"."quantity" = 0 and "fry_batch_entries"."value" < 0)
          or ("fry_batch_entries"."type" = 'release' and "fry_batch_entries"."quantity" < 0 and "fry_batch_entries"."value" <= 0))
        and "fry_batch_entries"."count_after" >= 0 and "fry_batch_entries"."value_after" >= 0
        and "fry_batch_entries"."stage_after" in ('eggs','fry','juvenile','grow_out'))
);
--> statement-breakpoint
CREATE TABLE "fry_batches" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"event_id" uuid NOT NULL,
	"pair_id" uuid NOT NULL,
	"listing_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"tank_id" uuid,
	"stage" text NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"value" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"notes" text,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"close_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fry_batches_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "fry_batches_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "fry_batches_event_key" UNIQUE("tenant_id","event_id"),
	CONSTRAINT "fry_batches_stage_check" CHECK ("fry_batches"."stage" in ('eggs','fry','juvenile','grow_out')),
	CONSTRAINT "fry_batches_amounts_check" CHECK ("fry_batches"."count" >= 0 and "fry_batches"."value" >= 0
        and (("fry_batches"."status" = 'active' and "fry_batches"."closed_at" is null)
          or ("fry_batches"."status" = 'closed' and "fry_batches"."closed_at" is not null and "fry_batches"."count" = 0 and "fry_batches"."value" = 0)))
);
--> statement-breakpoint
CREATE TABLE "fry_costs" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"fry_batch_id" uuid NOT NULL,
	"incurred_on" date NOT NULL,
	"description" text NOT NULL,
	"amount" bigint NOT NULL,
	"mode" text NOT NULL,
	"account_id" uuid NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fry_costs_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "fry_costs_check" CHECK ("fry_costs"."amount" > 0 and "fry_costs"."mode" in ('paid','allocated')
        and (("fry_costs"."voided_at" is null) = ("fry_costs"."void_reason" is null)))
);
--> statement-breakpoint
CREATE TABLE "fry_feedings" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"fry_batch_id" uuid NOT NULL,
	"fed_at" timestamp with time zone NOT NULL,
	"food" text NOT NULL,
	"amount" text,
	"variant_id" uuid,
	"quantity" numeric(18, 3),
	"cost" bigint DEFAULT 0 NOT NULL,
	"notes" text,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fry_feedings_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "fry_feedings_stock_check" CHECK ((("fry_feedings"."variant_id" is null) = ("fry_feedings"."quantity" is null)) and ("fry_feedings"."quantity" is null or "fry_feedings"."quantity" > 0)
        and "fry_feedings"."cost" >= 0 and ("fry_feedings"."variant_id" is not null or "fry_feedings"."cost" = 0))
);
--> statement-breakpoint
CREATE TABLE "fry_growth_records" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"fry_batch_id" uuid NOT NULL,
	"measured_on" date NOT NULL,
	"sample_size" integer NOT NULL,
	"avg_length_mm" numeric(8, 1),
	"avg_weight_g" numeric(10, 3),
	"notes" text,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fry_growth_records_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "fry_growth_records_check" CHECK ("fry_growth_records"."sample_size" > 0 and ("fry_growth_records"."avg_length_mm" is not null or "fry_growth_records"."avg_weight_g" is not null)
        and coalesce("fry_growth_records"."avg_length_mm", 1) > 0 and coalesce("fry_growth_records"."avg_weight_g", 1) > 0)
);
--> statement-breakpoint
CREATE TABLE "fry_releases" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"fry_batch_id" uuid NOT NULL,
	"released_on" date NOT NULL,
	"quantity" integer NOT NULL,
	"value" bigint NOT NULL,
	"listing_id" uuid NOT NULL,
	"tank_id" uuid,
	"batch_id" uuid NOT NULL,
	"status" text NOT NULL,
	"notes" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fry_releases_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "fry_releases_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "fry_releases_batch_key" UNIQUE("tenant_id","batch_id"),
	CONSTRAINT "fry_releases_check" CHECK ("fry_releases"."quantity" > 0 and "fry_releases"."value" >= 0 and "fry_releases"."status" in ('saleable','quarantine'))
);
--> statement-breakpoint
CREATE TABLE "treatment_fry_batches" (
	"tenant_id" uuid NOT NULL,
	"treatment_id" uuid NOT NULL,
	"fry_batch_id" uuid NOT NULL,
	"count_at_start" integer NOT NULL,
	CONSTRAINT "treatment_fry_batches_tenant_id_treatment_id_fry_batch_id_pk" PRIMARY KEY("tenant_id","treatment_id","fry_batch_id"),
	CONSTRAINT "treatment_fry_batches_check" CHECK ("treatment_fry_batches"."count_at_start" > 0)
);
--> statement-breakpoint
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_type_check";--> statement-breakpoint
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_source_check";--> statement-breakpoint
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_sign_check";--> statement-breakpoint
ALTER TABLE "journal_entries" DROP CONSTRAINT "journal_entries_source_check";--> statement-breakpoint
ALTER TABLE "livestock_batches" DROP CONSTRAINT "livestock_batches_status_check";--> statement-breakpoint
ALTER TABLE "livestock_movements" DROP CONSTRAINT "livestock_movements_type_check";--> statement-breakpoint
ALTER TABLE "livestock_movements" DROP CONSTRAINT "livestock_movements_source_check";--> statement-breakpoint
ALTER TABLE "livestock_movements" DROP CONSTRAINT "livestock_movements_sign_check";--> statement-breakpoint
ALTER TABLE "livestock_status_events" DROP CONSTRAINT "livestock_status_events_status_check";--> statement-breakpoint
ALTER TABLE "tank_maintenance_logs" DROP CONSTRAINT "tank_maintenance_logs_task_check";--> statement-breakpoint
ALTER TABLE "tank_maintenance_schedules" DROP CONSTRAINT "tank_maintenance_schedules_task_check";--> statement-breakpoint
ALTER TABLE "treatment_batches" DROP CONSTRAINT "treatment_batches_check";--> statement-breakpoint
ALTER TABLE "livestock_batches" ADD COLUMN "source_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "livestock_batches" ADD COLUMN "source_fry_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "livestock_settings" ADD COLUMN "bred_quarantine" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "breeding_events" ADD CONSTRAINT "breeding_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "breeding_events" ADD CONSTRAINT "breeding_events_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "breeding_events" ADD CONSTRAINT "breeding_events_pair_fk" FOREIGN KEY ("tenant_id","pair_id") REFERENCES "public"."breeding_pairs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "breeding_events" ADD CONSTRAINT "breeding_events_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "breeding_pair_parents" ADD CONSTRAINT "breeding_pair_parents_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "breeding_pair_parents" ADD CONSTRAINT "breeding_pair_parents_pair_fk" FOREIGN KEY ("tenant_id","pair_id") REFERENCES "public"."breeding_pairs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "breeding_pair_parents" ADD CONSTRAINT "breeding_pair_parents_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."livestock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "breeding_pair_parents" ADD CONSTRAINT "breeding_pair_parents_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."livestock_items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "breeding_pairs" ADD CONSTRAINT "breeding_pairs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "breeding_pairs" ADD CONSTRAINT "breeding_pairs_retired_by_users_id_fk" FOREIGN KEY ("retired_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "breeding_pairs" ADD CONSTRAINT "breeding_pairs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "breeding_pairs" ADD CONSTRAINT "breeding_pairs_listing_fk" FOREIGN KEY ("tenant_id","listing_id") REFERENCES "public"."species_listings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "breeding_pairs" ADD CONSTRAINT "breeding_pairs_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouses"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "breeding_pairs" ADD CONSTRAINT "breeding_pairs_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broodstock_assignments" ADD CONSTRAINT "broodstock_assignments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broodstock_assignments" ADD CONSTRAINT "broodstock_assignments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broodstock_assignments" ADD CONSTRAINT "broodstock_assignments_from_fk" FOREIGN KEY ("tenant_id","from_batch_id") REFERENCES "public"."livestock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broodstock_assignments" ADD CONSTRAINT "broodstock_assignments_to_fk" FOREIGN KEY ("tenant_id","to_batch_id") REFERENCES "public"."livestock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broodstock_assignments" ADD CONSTRAINT "broodstock_assignments_from_tank_fk" FOREIGN KEY ("tenant_id","from_tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "broodstock_assignments" ADD CONSTRAINT "broodstock_assignments_to_tank_fk" FOREIGN KEY ("tenant_id","to_tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_batch_entries" ADD CONSTRAINT "fry_batch_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_batch_entries" ADD CONSTRAINT "fry_batch_entries_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_batch_entries" ADD CONSTRAINT "fry_batch_entries_batch_fk" FOREIGN KEY ("tenant_id","fry_batch_id") REFERENCES "public"."fry_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_batch_entries" ADD CONSTRAINT "fry_batch_entries_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_batches" ADD CONSTRAINT "fry_batches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_batches" ADD CONSTRAINT "fry_batches_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_batches" ADD CONSTRAINT "fry_batches_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_batches" ADD CONSTRAINT "fry_batches_event_fk" FOREIGN KEY ("tenant_id","event_id") REFERENCES "public"."breeding_events"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_batches" ADD CONSTRAINT "fry_batches_pair_fk" FOREIGN KEY ("tenant_id","pair_id") REFERENCES "public"."breeding_pairs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_batches" ADD CONSTRAINT "fry_batches_listing_fk" FOREIGN KEY ("tenant_id","listing_id") REFERENCES "public"."species_listings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_batches" ADD CONSTRAINT "fry_batches_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouses"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_batches" ADD CONSTRAINT "fry_batches_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_costs" ADD CONSTRAINT "fry_costs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_costs" ADD CONSTRAINT "fry_costs_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_costs" ADD CONSTRAINT "fry_costs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_costs" ADD CONSTRAINT "fry_costs_batch_fk" FOREIGN KEY ("tenant_id","fry_batch_id") REFERENCES "public"."fry_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_costs" ADD CONSTRAINT "fry_costs_account_fk" FOREIGN KEY ("tenant_id","account_id") REFERENCES "public"."gl_accounts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_feedings" ADD CONSTRAINT "fry_feedings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_feedings" ADD CONSTRAINT "fry_feedings_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_feedings" ADD CONSTRAINT "fry_feedings_batch_fk" FOREIGN KEY ("tenant_id","fry_batch_id") REFERENCES "public"."fry_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_feedings" ADD CONSTRAINT "fry_feedings_variant_fk" FOREIGN KEY ("tenant_id","variant_id") REFERENCES "public"."product_variants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_growth_records" ADD CONSTRAINT "fry_growth_records_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_growth_records" ADD CONSTRAINT "fry_growth_records_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_growth_records" ADD CONSTRAINT "fry_growth_records_batch_fk" FOREIGN KEY ("tenant_id","fry_batch_id") REFERENCES "public"."fry_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_releases" ADD CONSTRAINT "fry_releases_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_releases" ADD CONSTRAINT "fry_releases_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_releases" ADD CONSTRAINT "fry_releases_fry_fk" FOREIGN KEY ("tenant_id","fry_batch_id") REFERENCES "public"."fry_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_releases" ADD CONSTRAINT "fry_releases_listing_fk" FOREIGN KEY ("tenant_id","listing_id") REFERENCES "public"."species_listings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_releases" ADD CONSTRAINT "fry_releases_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fry_releases" ADD CONSTRAINT "fry_releases_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."livestock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "treatment_fry_batches" ADD CONSTRAINT "treatment_fry_batches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "treatment_fry_batches" ADD CONSTRAINT "treatment_fry_batches_treatment_fk" FOREIGN KEY ("tenant_id","treatment_id") REFERENCES "public"."livestock_treatments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "treatment_fry_batches" ADD CONSTRAINT "treatment_fry_batches_fry_fk" FOREIGN KEY ("tenant_id","fry_batch_id") REFERENCES "public"."fry_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "breeding_events_pair_idx" ON "breeding_events" USING btree ("tenant_id","pair_id","spawned_on");--> statement-breakpoint
CREATE INDEX "breeding_pair_parents_pair_idx" ON "breeding_pair_parents" USING btree ("tenant_id","pair_id");--> statement-breakpoint
CREATE INDEX "breeding_pair_parents_batch_idx" ON "breeding_pair_parents" USING btree ("tenant_id","batch_id");--> statement-breakpoint
CREATE INDEX "breeding_pairs_status_idx" ON "breeding_pairs" USING btree ("tenant_id","status","id");--> statement-breakpoint
CREATE INDEX "fry_batch_entries_batch_idx" ON "fry_batch_entries" USING btree ("tenant_id","fry_batch_id","id");--> statement-breakpoint
CREATE INDEX "fry_batch_entries_source_idx" ON "fry_batch_entries" USING btree ("tenant_id","source_type","source_id");--> statement-breakpoint
CREATE INDEX "fry_batches_status_idx" ON "fry_batches" USING btree ("tenant_id","status","id");--> statement-breakpoint
CREATE INDEX "fry_batches_pair_idx" ON "fry_batches" USING btree ("tenant_id","pair_id");--> statement-breakpoint
CREATE INDEX "fry_batches_tank_idx" ON "fry_batches" USING btree ("tenant_id","tank_id");--> statement-breakpoint
CREATE INDEX "fry_costs_batch_idx" ON "fry_costs" USING btree ("tenant_id","fry_batch_id","id");--> statement-breakpoint
CREATE INDEX "fry_feedings_batch_idx" ON "fry_feedings" USING btree ("tenant_id","fry_batch_id","id");--> statement-breakpoint
CREATE INDEX "fry_growth_records_batch_idx" ON "fry_growth_records" USING btree ("tenant_id","fry_batch_id","measured_on");--> statement-breakpoint
CREATE INDEX "fry_releases_fry_idx" ON "fry_releases" USING btree ("tenant_id","fry_batch_id");--> statement-breakpoint
CREATE INDEX "treatment_fry_batches_fry_idx" ON "treatment_fry_batches" USING btree ("tenant_id","fry_batch_id");--> statement-breakpoint
ALTER TABLE "livestock_batches" ADD CONSTRAINT "livestock_batches_source_batch_fk" FOREIGN KEY ("tenant_id","source_batch_id") REFERENCES "public"."livestock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_batches" ADD CONSTRAINT "livestock_batches_source_fry_fk" FOREIGN KEY ("tenant_id","source_fry_batch_id") REFERENCES "public"."fry_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "livestock_batches_fry_idx" ON "livestock_batches" USING btree ("tenant_id","source_fry_batch_id");--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_type_check" CHECK ("inventory_movements"."type" in ('opening','adjustment','count','transfer_out','transfer_in','transfer_shortage','receipt','purchase_return','sale','sale_void','sale_return','treatment_use','breeding_use'));--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_source_check" CHECK ("inventory_movements"."source_type" in ('stock_adjustment','stock_count','stock_transfer','goods_receipt','purchase_return','sale','sale_return','livestock_treatment','fry_feeding'));--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_sign_check" CHECK ("inventory_movements"."quantity" <> 0 and ("inventory_movements"."value" = 0 or sign("inventory_movements"."value") = sign("inventory_movements"."quantity"))
        and ("inventory_movements"."type" not in ('opening','transfer_in','receipt','sale_void','sale_return') or "inventory_movements"."quantity" > 0)
        and ("inventory_movements"."type" not in ('transfer_out','transfer_shortage','purchase_return','sale','treatment_use','breeding_use') or "inventory_movements"."quantity" < 0));--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_source_check" CHECK ("journal_entries"."source_type" in ('manual','sale','sale_return','cash_session','pos_exception','customer_payment',
        'customer_account_entry','loyalty_transaction','stock_adjustment','stock_count','stock_transfer','goods_receipt',
        'purchase_return','supplier_invoice','supplier_payment','expense','livestock_batch','livestock_mortality',
        'livestock_write_down','treatment_dose','fry_feeding','fry_cost','fry_release','fry_batch')
        and (("journal_entries"."source_type" = 'manual') = ("journal_entries"."source_id" is null)));--> statement-breakpoint
ALTER TABLE "livestock_batches" ADD CONSTRAINT "livestock_batches_bred_check" CHECK ("livestock_batches"."source_fry_batch_id" is null or "livestock_batches"."origin" = 'bred');--> statement-breakpoint
ALTER TABLE "livestock_batches" ADD CONSTRAINT "livestock_batches_status_check" CHECK ("livestock_batches"."status" in ('quarantine','saleable','on_hold','sick','broodstock','depleted')
        and ("livestock_batches"."status" <> 'quarantine' or "livestock_batches"."quarantine_until" is not null));--> statement-breakpoint
ALTER TABLE "livestock_movements" ADD CONSTRAINT "livestock_movements_type_check" CHECK ("livestock_movements"."type" in ('opening','mortality','mortality_void','receipt','sale','sale_void','transfer_out',
        'transfer_in','write_down','return_in','treatment_cost','broodstock_out','broodstock_in','bred_in'));--> statement-breakpoint
ALTER TABLE "livestock_movements" ADD CONSTRAINT "livestock_movements_source_check" CHECK ("livestock_movements"."source_type" in ('livestock_batch','livestock_mortality','goods_receipt','sale','sale_return',
        'pos_exception','livestock_transfer','livestock_write_down','livestock_treatment','broodstock_assignment',
        'fry_release'));--> statement-breakpoint
ALTER TABLE "livestock_movements" ADD CONSTRAINT "livestock_movements_sign_check" CHECK ((("livestock_movements"."type" = 'write_down' and "livestock_movements"."quantity" = 0 and "livestock_movements"."value" < 0)
          or ("livestock_movements"."type" = 'treatment_cost' and "livestock_movements"."quantity" = 0 and "livestock_movements"."value" > 0)
          or ("livestock_movements"."type" not in ('write_down','treatment_cost') and "livestock_movements"."quantity" <> 0 and ("livestock_movements"."value" = 0 or sign("livestock_movements"."value") = sign("livestock_movements"."quantity"))))
        and ("livestock_movements"."type" not in ('opening','mortality_void','receipt','sale_void','transfer_in','return_in','broodstock_in','bred_in') or "livestock_movements"."quantity" > 0)
        and ("livestock_movements"."type" not in ('mortality','sale','transfer_out','broodstock_out') or "livestock_movements"."quantity" < 0)
        and "livestock_movements"."unit_cost" >= 0 and "livestock_movements"."on_hand_after" >= 0 and "livestock_movements"."value_after" >= 0);--> statement-breakpoint
ALTER TABLE "livestock_status_events" ADD CONSTRAINT "livestock_status_events_status_check" CHECK ("livestock_status_events"."to_status" in ('quarantine','saleable','on_hold','sick','broodstock','depleted')
        and ("livestock_status_events"."from_status" is null or "livestock_status_events"."from_status" in ('quarantine','saleable','on_hold','sick','broodstock','depleted')));--> statement-breakpoint
ALTER TABLE "tank_maintenance_logs" ADD CONSTRAINT "tank_maintenance_logs_task_check" CHECK ("tank_maintenance_logs"."task" in ('water_change','filter_clean','glass_clean','gravel_vacuum','equipment_check','water_test','dosing','plant_trim','feeding','other'));--> statement-breakpoint
ALTER TABLE "tank_maintenance_schedules" ADD CONSTRAINT "tank_maintenance_schedules_task_check" CHECK ("tank_maintenance_schedules"."task" in ('water_change','filter_clean','glass_clean','gravel_vacuum','equipment_check','water_test','dosing','plant_trim','feeding','other'));--> statement-breakpoint
ALTER TABLE "treatment_batches" ADD CONSTRAINT "treatment_batches_check" CHECK ("treatment_batches"."heads_at_start" > 0 and "treatment_batches"."previous_status" in ('quarantine','saleable','on_hold','sick','broodstock'));