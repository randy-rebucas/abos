CREATE TABLE "health_observations" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"batch_id" uuid NOT NULL,
	"tank_id" uuid,
	"item_id" uuid,
	"observed_at" timestamp with time zone NOT NULL,
	"symptoms" text[] NOT NULL,
	"severity" text NOT NULL,
	"affected_count" integer,
	"notes" text,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "health_observations_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "health_observations_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "health_observations_severity_check" CHECK ("health_observations"."severity" in ('mild','moderate','severe')),
	CONSTRAINT "health_observations_symptoms_check" CHECK ("health_observations"."symptoms" <@ array['white_spots','fin_damage','clamped_fins','lethargy','not_eating','gasping',
        'rapid_breathing','erratic_swimming','flashing','bloating','cloudy_eyes','swollen_eyes','ulcers','discolouration',
        'cotton_growth','wasting','buoyancy','excess_mucus','other']::text[]
        and (cardinality("health_observations"."symptoms") > 0 or "health_observations"."notes" is not null)),
	CONSTRAINT "health_observations_count_check" CHECK ("health_observations"."affected_count" is null or "health_observations"."affected_count" > 0)
);
--> statement-breakpoint
CREATE TABLE "livestock_treatments" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"tank_id" uuid,
	"reason" text NOT NULL,
	"observation_id" uuid,
	"started_at" timestamp with time zone NOT NULL,
	"started_by" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"outcome" text,
	"closing_notes" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "livestock_treatments_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "livestock_treatments_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "livestock_treatments_status_check" CHECK (("livestock_treatments"."status" = 'active' and "livestock_treatments"."closed_at" is null and "livestock_treatments"."outcome" is null)
        or ("livestock_treatments"."status" = 'closed' and "livestock_treatments"."closed_at" is not null
            and "livestock_treatments"."outcome" in ('recovered','improved','no_change','worsened','died','stopped')))
);
--> statement-breakpoint
CREATE TABLE "tank_maintenance_logs" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"tank_id" uuid NOT NULL,
	"schedule_id" uuid,
	"task" text NOT NULL,
	"performed_at" timestamp with time zone NOT NULL,
	"water_change_percent" integer,
	"notes" text,
	"performed_by" uuid,
	"previous_due_on" date,
	"previous_done_on" date,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tank_maintenance_logs_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "tank_maintenance_logs_task_check" CHECK ("tank_maintenance_logs"."task" in ('water_change','filter_clean','glass_clean','gravel_vacuum','equipment_check','water_test','dosing','plant_trim','other')),
	CONSTRAINT "tank_maintenance_logs_percent_check" CHECK ("tank_maintenance_logs"."water_change_percent" is null or ("tank_maintenance_logs"."task" = 'water_change' and "tank_maintenance_logs"."water_change_percent" between 1 and 100)),
	CONSTRAINT "tank_maintenance_logs_void_check" CHECK (("tank_maintenance_logs"."voided_at" is null) = ("tank_maintenance_logs"."void_reason" is null))
);
--> statement-breakpoint
CREATE TABLE "tank_maintenance_schedules" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"tank_id" uuid NOT NULL,
	"task" text NOT NULL,
	"title" text NOT NULL,
	"interval_days" integer NOT NULL,
	"next_due_on" date NOT NULL,
	"last_done_on" date,
	"active" boolean DEFAULT true NOT NULL,
	"notes" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tank_maintenance_schedules_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "tank_maintenance_schedules_task_check" CHECK ("tank_maintenance_schedules"."task" in ('water_change','filter_clean','glass_clean','gravel_vacuum','equipment_check','water_test','dosing','plant_trim','other')),
	CONSTRAINT "tank_maintenance_schedules_interval_check" CHECK ("tank_maintenance_schedules"."interval_days" between 1 and 365)
);
--> statement-breakpoint
CREATE TABLE "tank_parameter_ranges" (
	"tenant_id" uuid NOT NULL,
	"tank_id" uuid NOT NULL,
	"parameter" text NOT NULL,
	"min_value" numeric(12, 3) NOT NULL,
	"max_value" numeric(12, 3) NOT NULL,
	"note" text,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tank_parameter_ranges_tenant_id_tank_id_parameter_pk" PRIMARY KEY("tenant_id","tank_id","parameter"),
	CONSTRAINT "tank_parameter_ranges_parameter_check" CHECK ("tank_parameter_ranges"."parameter" in ('temperature','ph','ammonia','nitrite','nitrate','gh','kh','salinity','dissolved_oxygen','phosphate','conductivity')),
	CONSTRAINT "tank_parameter_ranges_check" CHECK ("tank_parameter_ranges"."min_value" <= "tank_parameter_ranges"."max_value")
);
--> statement-breakpoint
CREATE TABLE "treatment_batches" (
	"tenant_id" uuid NOT NULL,
	"treatment_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"heads_at_start" integer NOT NULL,
	"previous_status" text NOT NULL,
	CONSTRAINT "treatment_batches_tenant_id_treatment_id_batch_id_pk" PRIMARY KEY("tenant_id","treatment_id","batch_id"),
	CONSTRAINT "treatment_batches_check" CHECK ("treatment_batches"."heads_at_start" > 0 and "treatment_batches"."previous_status" in ('quarantine','saleable','on_hold','sick'))
);
--> statement-breakpoint
CREATE TABLE "treatment_doses" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"treatment_id" uuid NOT NULL,
	"given_at" timestamp with time zone NOT NULL,
	"medication" text NOT NULL,
	"amount" text,
	"variant_id" uuid,
	"quantity" numeric(18, 3),
	"cost" bigint DEFAULT 0 NOT NULL,
	"notes" text,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "treatment_doses_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "treatment_doses_stock_check" CHECK ((("treatment_doses"."variant_id" is null) = ("treatment_doses"."quantity" is null)) and ("treatment_doses"."quantity" is null or "treatment_doses"."quantity" > 0)
        and "treatment_doses"."cost" >= 0 and ("treatment_doses"."variant_id" is not null or "treatment_doses"."cost" = 0))
);
--> statement-breakpoint
CREATE TABLE "water_profile_citations" (
	"profile_id" uuid NOT NULL,
	"parameter" text NOT NULL,
	"source_id" uuid NOT NULL,
	"note" text,
	CONSTRAINT "water_profile_citations_profile_id_parameter_source_id_pk" PRIMARY KEY("profile_id","parameter","source_id"),
	CONSTRAINT "water_profile_citations_parameter_check" CHECK ("water_profile_citations"."parameter" in ('temperature','ph','ammonia','nitrite','nitrate','gh','kh','salinity','dissolved_oxygen','phosphate','conductivity'))
);
--> statement-breakpoint
CREATE TABLE "water_profiles" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"name" text NOT NULL,
	"water_type" text NOT NULL,
	"description" text,
	"ranges" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"published_version" integer,
	"unpublished_changes" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "water_profiles_water_type_check" CHECK ("water_profiles"."water_type" in ('freshwater','brackish','marine')),
	CONSTRAINT "water_profiles_status_check" CHECK ("water_profiles"."status" in ('draft','published','archived')),
	CONSTRAINT "water_profiles_published_check" CHECK (("water_profiles"."status" = 'draft' or "water_profiles"."published_version" is not null) and coalesce("water_profiles"."published_version", 1) >= 1),
	CONSTRAINT "water_profiles_ranges_check" CHECK (jsonb_typeof("water_profiles"."ranges") = 'array')
);
--> statement-breakpoint
CREATE TABLE "water_readings" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"test_id" uuid NOT NULL,
	"tank_id" uuid NOT NULL,
	"parameter" text NOT NULL,
	"value" numeric(12, 3) NOT NULL,
	"range_min" numeric(12, 3),
	"range_max" numeric(12, 3),
	"evaluation" text NOT NULL,
	"measured_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "water_readings_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "water_readings_test_parameter_key" UNIQUE("test_id","parameter"),
	CONSTRAINT "water_readings_parameter_check" CHECK ("water_readings"."parameter" in ('temperature','ph','ammonia','nitrite','nitrate','gh','kh','salinity','dissolved_oxygen','phosphate','conductivity')),
	CONSTRAINT "water_readings_evaluation_check" CHECK ("water_readings"."evaluation" in ('in_range','low','high','no_reference')),
	CONSTRAINT "water_readings_range_check" CHECK (("water_readings"."range_min" is null) = ("water_readings"."range_max" is null) and "water_readings"."range_min" <= "water_readings"."range_max"
        and (("water_readings"."evaluation" = 'no_reference') = ("water_readings"."range_min" is null)))
);
--> statement-breakpoint
CREATE TABLE "water_tests" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"tank_id" uuid NOT NULL,
	"measured_at" timestamp with time zone NOT NULL,
	"method" text NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"maintenance_id" uuid,
	"notes" text,
	"recorded_by" uuid,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "water_tests_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "water_tests_method_check" CHECK ("water_tests"."method" in ('test_strip','liquid_kit','meter','sensor','lab')),
	CONSTRAINT "water_tests_source_check" CHECK ("water_tests"."source" in ('manual','maintenance') and (("water_tests"."source" = 'maintenance') = ("water_tests"."maintenance_id" is not null))),
	CONSTRAINT "water_tests_void_check" CHECK (("water_tests"."voided_at" is null) = ("water_tests"."void_reason" is null))
);
--> statement-breakpoint
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_type_check";--> statement-breakpoint
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_source_check";--> statement-breakpoint
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_sign_check";--> statement-breakpoint
ALTER TABLE "journal_entries" DROP CONSTRAINT "journal_entries_source_check";--> statement-breakpoint
ALTER TABLE "knowledge_versions" DROP CONSTRAINT "knowledge_versions_entity_check";--> statement-breakpoint
ALTER TABLE "livestock_movements" DROP CONSTRAINT "livestock_movements_type_check";--> statement-breakpoint
ALTER TABLE "livestock_movements" DROP CONSTRAINT "livestock_movements_source_check";--> statement-breakpoint
ALTER TABLE "livestock_movements" DROP CONSTRAINT "livestock_movements_sign_check";--> statement-breakpoint
ALTER TABLE "tanks" ADD COLUMN "profile_id" uuid;--> statement-breakpoint
ALTER TABLE "health_observations" ADD CONSTRAINT "health_observations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_observations" ADD CONSTRAINT "health_observations_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_observations" ADD CONSTRAINT "health_observations_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."livestock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_observations" ADD CONSTRAINT "health_observations_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_observations" ADD CONSTRAINT "health_observations_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."livestock_items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_treatments" ADD CONSTRAINT "livestock_treatments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_treatments" ADD CONSTRAINT "livestock_treatments_started_by_users_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_treatments" ADD CONSTRAINT "livestock_treatments_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_treatments" ADD CONSTRAINT "livestock_treatments_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouses"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_treatments" ADD CONSTRAINT "livestock_treatments_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_treatments" ADD CONSTRAINT "livestock_treatments_observation_fk" FOREIGN KEY ("tenant_id","observation_id") REFERENCES "public"."health_observations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_maintenance_logs" ADD CONSTRAINT "tank_maintenance_logs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_maintenance_logs" ADD CONSTRAINT "tank_maintenance_logs_performed_by_users_id_fk" FOREIGN KEY ("performed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_maintenance_logs" ADD CONSTRAINT "tank_maintenance_logs_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_maintenance_logs" ADD CONSTRAINT "tank_maintenance_logs_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_maintenance_logs" ADD CONSTRAINT "tank_maintenance_logs_schedule_fk" FOREIGN KEY ("tenant_id","schedule_id") REFERENCES "public"."tank_maintenance_schedules"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_maintenance_schedules" ADD CONSTRAINT "tank_maintenance_schedules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_maintenance_schedules" ADD CONSTRAINT "tank_maintenance_schedules_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_maintenance_schedules" ADD CONSTRAINT "tank_maintenance_schedules_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_parameter_ranges" ADD CONSTRAINT "tank_parameter_ranges_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_parameter_ranges" ADD CONSTRAINT "tank_parameter_ranges_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_parameter_ranges" ADD CONSTRAINT "tank_parameter_ranges_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "treatment_batches" ADD CONSTRAINT "treatment_batches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "treatment_batches" ADD CONSTRAINT "treatment_batches_treatment_fk" FOREIGN KEY ("tenant_id","treatment_id") REFERENCES "public"."livestock_treatments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "treatment_batches" ADD CONSTRAINT "treatment_batches_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."livestock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "treatment_doses" ADD CONSTRAINT "treatment_doses_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "treatment_doses" ADD CONSTRAINT "treatment_doses_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "treatment_doses" ADD CONSTRAINT "treatment_doses_treatment_fk" FOREIGN KEY ("tenant_id","treatment_id") REFERENCES "public"."livestock_treatments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "treatment_doses" ADD CONSTRAINT "treatment_doses_variant_fk" FOREIGN KEY ("tenant_id","variant_id") REFERENCES "public"."product_variants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "water_profile_citations" ADD CONSTRAINT "water_profile_citations_profile_id_water_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."water_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "water_profile_citations" ADD CONSTRAINT "water_profile_citations_source_id_knowledge_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."knowledge_sources"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "water_profiles" ADD CONSTRAINT "water_profiles_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "water_profiles" ADD CONSTRAINT "water_profiles_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "water_readings" ADD CONSTRAINT "water_readings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "water_readings" ADD CONSTRAINT "water_readings_test_fk" FOREIGN KEY ("tenant_id","test_id") REFERENCES "public"."water_tests"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "water_readings" ADD CONSTRAINT "water_readings_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "water_tests" ADD CONSTRAINT "water_tests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "water_tests" ADD CONSTRAINT "water_tests_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "water_tests" ADD CONSTRAINT "water_tests_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "water_tests" ADD CONSTRAINT "water_tests_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "water_tests" ADD CONSTRAINT "water_tests_maintenance_fk" FOREIGN KEY ("tenant_id","maintenance_id") REFERENCES "public"."tank_maintenance_logs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "health_observations_batch_idx" ON "health_observations" USING btree ("tenant_id","batch_id","id");--> statement-breakpoint
CREATE INDEX "livestock_treatments_status_idx" ON "livestock_treatments" USING btree ("tenant_id","status","id");--> statement-breakpoint
CREATE INDEX "tank_maintenance_logs_tank_idx" ON "tank_maintenance_logs" USING btree ("tenant_id","tank_id","performed_at");--> statement-breakpoint
CREATE INDEX "tank_maintenance_logs_schedule_idx" ON "tank_maintenance_logs" USING btree ("tenant_id","schedule_id");--> statement-breakpoint
CREATE INDEX "tank_maintenance_schedules_due_idx" ON "tank_maintenance_schedules" USING btree ("tenant_id","active","next_due_on");--> statement-breakpoint
CREATE INDEX "tank_maintenance_schedules_tank_idx" ON "tank_maintenance_schedules" USING btree ("tenant_id","tank_id");--> statement-breakpoint
CREATE INDEX "treatment_batches_batch_idx" ON "treatment_batches" USING btree ("tenant_id","batch_id");--> statement-breakpoint
CREATE INDEX "treatment_doses_treatment_idx" ON "treatment_doses" USING btree ("tenant_id","treatment_id","id");--> statement-breakpoint
CREATE INDEX "water_profile_citations_source_idx" ON "water_profile_citations" USING btree ("source_id");--> statement-breakpoint
CREATE UNIQUE INDEX "water_profiles_name_key" ON "water_profiles" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "water_readings_tank_idx" ON "water_readings" USING btree ("tenant_id","tank_id","parameter","measured_at");--> statement-breakpoint
CREATE INDEX "water_tests_tank_idx" ON "water_tests" USING btree ("tenant_id","tank_id","measured_at");--> statement-breakpoint
ALTER TABLE "tanks" ADD CONSTRAINT "tanks_profile_id_water_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."water_profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_type_check" CHECK ("inventory_movements"."type" in ('opening','adjustment','count','transfer_out','transfer_in','transfer_shortage','receipt','purchase_return','sale','sale_void','sale_return','treatment_use'));--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_source_check" CHECK ("inventory_movements"."source_type" in ('stock_adjustment','stock_count','stock_transfer','goods_receipt','purchase_return','sale','sale_return','livestock_treatment'));--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_sign_check" CHECK ("inventory_movements"."quantity" <> 0 and ("inventory_movements"."value" = 0 or sign("inventory_movements"."value") = sign("inventory_movements"."quantity"))
        and ("inventory_movements"."type" not in ('opening','transfer_in','receipt','sale_void','sale_return') or "inventory_movements"."quantity" > 0)
        and ("inventory_movements"."type" not in ('transfer_out','transfer_shortage','purchase_return','sale','treatment_use') or "inventory_movements"."quantity" < 0));--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_source_check" CHECK ("journal_entries"."source_type" in ('manual','sale','sale_return','cash_session','pos_exception','customer_payment',
        'customer_account_entry','loyalty_transaction','stock_adjustment','stock_count','stock_transfer','goods_receipt',
        'purchase_return','supplier_invoice','supplier_payment','expense','livestock_batch','livestock_mortality',
        'livestock_write_down','treatment_dose')
        and (("journal_entries"."source_type" = 'manual') = ("journal_entries"."source_id" is null)));--> statement-breakpoint
ALTER TABLE "knowledge_versions" ADD CONSTRAINT "knowledge_versions_entity_check" CHECK ("knowledge_versions"."entity_type" in ('species','water_profile'));--> statement-breakpoint
ALTER TABLE "livestock_movements" ADD CONSTRAINT "livestock_movements_type_check" CHECK ("livestock_movements"."type" in ('opening','mortality','mortality_void','receipt','sale','sale_void','transfer_out',
        'transfer_in','write_down','return_in','treatment_cost'));--> statement-breakpoint
ALTER TABLE "livestock_movements" ADD CONSTRAINT "livestock_movements_source_check" CHECK ("livestock_movements"."source_type" in ('livestock_batch','livestock_mortality','goods_receipt','sale','sale_return',
        'pos_exception','livestock_transfer','livestock_write_down','livestock_treatment'));--> statement-breakpoint
ALTER TABLE "livestock_movements" ADD CONSTRAINT "livestock_movements_sign_check" CHECK ((("livestock_movements"."type" = 'write_down' and "livestock_movements"."quantity" = 0 and "livestock_movements"."value" < 0)
          or ("livestock_movements"."type" = 'treatment_cost' and "livestock_movements"."quantity" = 0 and "livestock_movements"."value" > 0)
          or ("livestock_movements"."type" not in ('write_down','treatment_cost') and "livestock_movements"."quantity" <> 0 and ("livestock_movements"."value" = 0 or sign("livestock_movements"."value") = sign("livestock_movements"."quantity"))))
        and ("livestock_movements"."type" not in ('opening','mortality_void','receipt','sale_void','transfer_in','return_in') or "livestock_movements"."quantity" > 0)
        and ("livestock_movements"."type" not in ('mortality','sale','transfer_out') or "livestock_movements"."quantity" < 0)
        and "livestock_movements"."unit_cost" >= 0 and "livestock_movements"."on_hand_after" >= 0 and "livestock_movements"."value_after" >= 0);