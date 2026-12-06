CREATE TABLE "service_aquariums" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"address_id" uuid,
	"name" text NOT NULL,
	"water_type" text NOT NULL,
	"volume_liters" numeric(10, 1),
	"profile_id" uuid,
	"shared_aquarium_id" uuid,
	"notes" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_aquariums_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "service_aquariums_water_type_check" CHECK ("service_aquariums"."water_type" in ('freshwater','brackish','marine')),
	CONSTRAINT "service_aquariums_status_check" CHECK ("service_aquariums"."status" in ('active','retired'))
);
--> statement-breakpoint
CREATE TABLE "service_bill_lines" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"bill_id" uuid NOT NULL,
	"material_id" uuid,
	"variant_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"description" text NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"unit_price" bigint NOT NULL,
	CONSTRAINT "service_bill_lines_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "service_bill_lines_no_key" UNIQUE("bill_id","line_no"),
	CONSTRAINT "service_bill_lines_quantity_check" CHECK ("service_bill_lines"."quantity" > 0),
	CONSTRAINT "service_bill_lines_price_check" CHECK ("service_bill_lines"."unit_price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "service_bills" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"customer_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"job_id" uuid,
	"contract_id" uuid,
	"period" date,
	"status" text DEFAULT 'open' NOT NULL,
	"currency" char(3) NOT NULL,
	"total" bigint NOT NULL,
	"sale_id" uuid,
	"cancelled_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_bills_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "service_bills_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "service_bills_source_check" CHECK (num_nonnulls("service_bills"."job_id", "service_bills"."period") = 1
        and ("service_bills"."period" is null or ("service_bills"."contract_id" is not null and extract(day from "service_bills"."period") = 1))),
	CONSTRAINT "service_bills_status_check" CHECK ("service_bills"."status" in ('open','charged','cancelled')),
	CONSTRAINT "service_bills_state_check" CHECK (("service_bills"."status" = 'charged') = ("service_bills"."sale_id" is not null)
        and ("service_bills"."status" = 'cancelled') = ("service_bills"."cancelled_reason" is not null)),
	CONSTRAINT "service_bills_total_check" CHECK ("service_bills"."total" >= 0)
);
--> statement-breakpoint
CREATE TABLE "service_contract_lines" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"contract_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"description" text NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"unit_price" bigint NOT NULL,
	CONSTRAINT "service_contract_lines_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "service_contract_lines_no_key" UNIQUE("contract_id","line_no"),
	CONSTRAINT "service_contract_lines_quantity_check" CHECK ("service_contract_lines"."quantity" > 0),
	CONSTRAINT "service_contract_lines_price_check" CHECK ("service_contract_lines"."unit_price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "service_contracts" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"customer_id" uuid NOT NULL,
	"aquarium_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"warehouse_id" uuid,
	"title" text NOT NULL,
	"instructions" text,
	"interval_days" integer NOT NULL,
	"visit_time" text NOT NULL,
	"duration_minutes" integer DEFAULT 60 NOT NULL,
	"technician_id" uuid,
	"starts_on" date NOT NULL,
	"ends_on" date,
	"billing" text NOT NULL,
	"monthly_fee" bigint,
	"fee_variant_id" uuid,
	"charge_materials" boolean DEFAULT true NOT NULL,
	"currency" char(3) NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"scheduled_through" date,
	"next_bill_on" date,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_contracts_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "service_contracts_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "service_contracts_interval_check" CHECK ("service_contracts"."interval_days" between 1 and 365),
	CONSTRAINT "service_contracts_time_check" CHECK ("service_contracts"."visit_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
	CONSTRAINT "service_contracts_duration_check" CHECK ("service_contracts"."duration_minutes" between 15 and 1440),
	CONSTRAINT "service_contracts_dates_check" CHECK ("service_contracts"."ends_on" is null or "service_contracts"."ends_on" >= "service_contracts"."starts_on"),
	CONSTRAINT "service_contracts_billing_check" CHECK ("service_contracts"."billing" in ('per_visit','monthly')),
	CONSTRAINT "service_contracts_fee_check" CHECK (("service_contracts"."billing" = 'monthly') = ("service_contracts"."monthly_fee" is not null and "service_contracts"."fee_variant_id" is not null)
        and coalesce("service_contracts"."monthly_fee", 0) >= 0),
	CONSTRAINT "service_contracts_status_check" CHECK ("service_contracts"."status" in ('active','paused','ended'))
);
--> statement-breakpoint
CREATE TABLE "service_job_materials" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"client_uuid" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"billable" boolean DEFAULT true NOT NULL,
	"status" text NOT NULL,
	"cost" bigint,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_job_materials_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "service_job_materials_client_key" UNIQUE("tenant_id","client_uuid"),
	CONSTRAINT "service_job_materials_quantity_check" CHECK ("service_job_materials"."quantity" > 0),
	CONSTRAINT "service_job_materials_status_check" CHECK ("service_job_materials"."status" in ('posted','shortfall','written_off')),
	CONSTRAINT "service_job_materials_cost_check" CHECK (("service_job_materials"."status" = 'posted') = ("service_job_materials"."cost" is not null))
);
--> statement-breakpoint
CREATE TABLE "service_job_photos" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"client_uuid" uuid NOT NULL,
	"kind" text DEFAULT 'other' NOT NULL,
	"caption" text,
	"storage_key" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_job_photos_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "service_job_photos_client_key" UNIQUE("tenant_id","client_uuid"),
	CONSTRAINT "service_job_photos_storage_key" UNIQUE("storage_key"),
	CONSTRAINT "service_job_photos_kind_check" CHECK ("service_job_photos"."kind" in ('before','after','other')),
	CONSTRAINT "service_job_photos_key_check" CHECK ("service_job_photos"."storage_key" like 'tenants/' || "service_job_photos"."tenant_id"::text || '/services/%')
);
--> statement-breakpoint
CREATE TABLE "service_job_readings" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"parameter" text NOT NULL,
	"value" numeric(12, 3) NOT NULL,
	"method" text NOT NULL,
	"range_min" numeric(12, 3),
	"range_max" numeric(12, 3),
	"evaluation" text NOT NULL,
	"measured_at" timestamp with time zone NOT NULL,
	CONSTRAINT "service_job_readings_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "service_job_readings_parameter_key" UNIQUE("job_id","parameter"),
	CONSTRAINT "service_job_readings_parameter_check" CHECK ("service_job_readings"."parameter" in ('temperature','ph','ammonia','nitrite','nitrate','gh','kh','salinity','dissolved_oxygen','phosphate','conductivity')),
	CONSTRAINT "service_job_readings_method_check" CHECK ("service_job_readings"."method" in ('test_strip','liquid_kit','meter','sensor','lab')),
	CONSTRAINT "service_job_readings_evaluation_check" CHECK ("service_job_readings"."evaluation" in ('in_range','low','high','no_reference')
        and ("service_job_readings"."evaluation" = 'no_reference') = ("service_job_readings"."range_min" is null)
        and ("service_job_readings"."range_min" is null) = ("service_job_readings"."range_max" is null))
);
--> statement-breakpoint
CREATE TABLE "service_job_technicians" (
	"tenant_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"lead" boolean DEFAULT false NOT NULL,
	CONSTRAINT "service_job_technicians_pkey" PRIMARY KEY("job_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "service_jobs" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"customer_id" uuid NOT NULL,
	"aquarium_id" uuid,
	"address_id" uuid,
	"branch_id" uuid NOT NULL,
	"warehouse_id" uuid,
	"request_id" uuid,
	"quotation_id" uuid,
	"contract_id" uuid,
	"contract_visit_on" date,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"instructions" text,
	"scheduled_start" timestamp with time zone NOT NULL,
	"duration_minutes" integer DEFAULT 60 NOT NULL,
	"billing" text NOT NULL,
	"charge_materials" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"summary" text,
	"tasks" text[] DEFAULT '{}'::text[] NOT NULL,
	"cancelled_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_jobs_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "service_jobs_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "service_jobs_kind_check" CHECK ("service_jobs"."kind" in ('installation','tank_cleaning','water_change','equipment_installation','equipment_repair','aquascaping','relocation','maintenance','other')),
	CONSTRAINT "service_jobs_duration_check" CHECK ("service_jobs"."duration_minutes" between 15 and 1440),
	CONSTRAINT "service_jobs_billing_check" CHECK ("service_jobs"."billing" in ('quotation','contract','materials')),
	CONSTRAINT "service_jobs_billing_source_check" CHECK (("service_jobs"."billing" = 'quotation') = ("service_jobs"."quotation_id" is not null)
        and ("service_jobs"."billing" = 'contract') = ("service_jobs"."contract_id" is not null)
        and ("service_jobs"."contract_id" is null) = ("service_jobs"."contract_visit_on" is null)),
	CONSTRAINT "service_jobs_status_check" CHECK ("service_jobs"."status" in ('scheduled','in_progress','completed','cancelled')),
	CONSTRAINT "service_jobs_progress_check" CHECK (("service_jobs"."status" not in ('in_progress','completed') or "service_jobs"."started_at" is not null)
        and ("service_jobs"."status" = 'completed') = ("service_jobs"."completed_at" is not null)
        and ("service_jobs"."status" = 'cancelled') = ("service_jobs"."cancelled_reason" is not null)
        and ("service_jobs"."completed_at" is null or "service_jobs"."completed_at" >= "service_jobs"."started_at"))
);
--> statement-breakpoint
CREATE TABLE "service_quotation_lines" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"quotation_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"description" text NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"unit_price" bigint NOT NULL,
	CONSTRAINT "service_quotation_lines_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "service_quotation_lines_no_key" UNIQUE("quotation_id","line_no"),
	CONSTRAINT "service_quotation_lines_quantity_check" CHECK ("service_quotation_lines"."quantity" > 0),
	CONSTRAINT "service_quotation_lines_price_check" CHECK ("service_quotation_lines"."unit_price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "service_quotations" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"request_id" uuid,
	"customer_id" uuid NOT NULL,
	"aquarium_id" uuid,
	"branch_id" uuid,
	"status" text DEFAULT 'draft' NOT NULL,
	"valid_until" date NOT NULL,
	"notes" text,
	"currency" char(3) NOT NULL,
	"total" bigint DEFAULT 0 NOT NULL,
	"sent_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"approval_method" text,
	"decision_note" text,
	"decided_by" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_quotations_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "service_quotations_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "service_quotations_status_check" CHECK ("service_quotations"."status" in ('draft','sent','approved','declined','withdrawn')),
	CONSTRAINT "service_quotations_approval_check" CHECK ("service_quotations"."approval_method" is null or "service_quotations"."approval_method" in ('in_app','in_person','phone','written')),
	CONSTRAINT "service_quotations_decided_check" CHECK (("service_quotations"."status" in ('approved','declined')) = ("service_quotations"."decided_at" is not null and "service_quotations"."approval_method" is not null)),
	CONSTRAINT "service_quotations_total_check" CHECK ("service_quotations"."total" >= 0)
);
--> statement-breakpoint
CREATE TABLE "service_reports" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"job_id" uuid NOT NULL,
	"report" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_reports_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "service_reports_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "service_reports_job_key" UNIQUE("tenant_id","job_id")
);
--> statement-breakpoint
CREATE TABLE "service_requests" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"customer_id" uuid NOT NULL,
	"aquarium_id" uuid,
	"address_id" uuid,
	"branch_id" uuid,
	"kind" text NOT NULL,
	"description" text NOT NULL,
	"preferred_from" date,
	"preferred_to" date,
	"source" text DEFAULT 'staff' NOT NULL,
	"shared_aquarium_id" uuid,
	"crm_link_id" uuid,
	"status" text DEFAULT 'open' NOT NULL,
	"closed_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_requests_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "service_requests_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "service_requests_kind_check" CHECK ("service_requests"."kind" in ('installation','tank_cleaning','water_change','equipment_installation','equipment_repair','aquascaping','relocation','maintenance','other')),
	CONSTRAINT "service_requests_source_check" CHECK ("service_requests"."source" in ('staff','customer_app')),
	CONSTRAINT "service_requests_status_check" CHECK ("service_requests"."status" in ('open','quoted','approved','scheduled','completed','declined','cancelled')),
	CONSTRAINT "service_requests_dates_check" CHECK ("service_requests"."preferred_from" is null or "service_requests"."preferred_to" is null or "service_requests"."preferred_from" <= "service_requests"."preferred_to"),
	CONSTRAINT "service_requests_closed_check" CHECK (("service_requests"."status" in ('declined','cancelled')) = ("service_requests"."closed_reason" is not null))
);
--> statement-breakpoint
CREATE TABLE "service_sync_issues" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"job_id" uuid NOT NULL,
	"work_record_id" uuid NOT NULL,
	"material_id" uuid,
	"reason" text,
	"status" text DEFAULT 'open' NOT NULL,
	"resolution" text,
	"note" text,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_sync_issues_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "service_sync_issues_kind_check" CHECK ("service_sync_issues"."kind" in ('job_changed','stock_shortfall')),
	CONSTRAINT "service_sync_issues_material_check" CHECK (("service_sync_issues"."kind" = 'stock_shortfall') = ("service_sync_issues"."material_id" is not null)),
	CONSTRAINT "service_sync_issues_status_check" CHECK ("service_sync_issues"."status" in ('open','resolved')),
	CONSTRAINT "service_sync_issues_resolution_check" CHECK (("service_sync_issues"."status" = 'resolved') = ("service_sync_issues"."resolution" is not null and "service_sync_issues"."resolved_at" is not null)
        and ("service_sync_issues"."resolution" is null or "service_sync_issues"."resolution" in ('applied','discarded','posted_from_stock','written_off')))
);
--> statement-breakpoint
CREATE TABLE "service_work_records" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"client_uuid" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"outcome" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_work_records_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "service_work_records_client_key" UNIQUE("tenant_id","client_uuid"),
	CONSTRAINT "service_work_records_outcome_check" CHECK ("service_work_records"."outcome" in ('applied','conflict'))
);
--> statement-breakpoint
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_type_check";--> statement-breakpoint
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_source_check";--> statement-breakpoint
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_sign_check";--> statement-breakpoint
ALTER TABLE "journal_entries" DROP CONSTRAINT "journal_entries_source_check";--> statement-breakpoint
ALTER TABLE "user_notifications" DROP CONSTRAINT "user_notifications_kind_check";--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "service_bill_line_id" uuid;--> statement-breakpoint
ALTER TABLE "service_aquariums" ADD CONSTRAINT "service_aquariums_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_aquariums" ADD CONSTRAINT "service_aquariums_profile_id_water_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."water_profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_aquariums" ADD CONSTRAINT "service_aquariums_shared_aquarium_id_customer_aquariums_id_fk" FOREIGN KEY ("shared_aquarium_id") REFERENCES "public"."customer_aquariums"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_aquariums" ADD CONSTRAINT "service_aquariums_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_aquariums" ADD CONSTRAINT "service_aquariums_address_fk" FOREIGN KEY ("tenant_id","address_id") REFERENCES "public"."customer_addresses"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_bill_lines" ADD CONSTRAINT "service_bill_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_bill_lines" ADD CONSTRAINT "service_bill_lines_bill_fk" FOREIGN KEY ("tenant_id","bill_id") REFERENCES "public"."service_bills"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_bill_lines" ADD CONSTRAINT "service_bill_lines_material_fk" FOREIGN KEY ("tenant_id","material_id") REFERENCES "public"."service_job_materials"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_bill_lines" ADD CONSTRAINT "service_bill_lines_variant_fk" FOREIGN KEY ("tenant_id","variant_id") REFERENCES "public"."product_variants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_bills" ADD CONSTRAINT "service_bills_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_bills" ADD CONSTRAINT "service_bills_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_bills" ADD CONSTRAINT "service_bills_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_bills" ADD CONSTRAINT "service_bills_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_bills" ADD CONSTRAINT "service_bills_job_fk" FOREIGN KEY ("tenant_id","job_id") REFERENCES "public"."service_jobs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_bills" ADD CONSTRAINT "service_bills_contract_fk" FOREIGN KEY ("tenant_id","contract_id") REFERENCES "public"."service_contracts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_bills" ADD CONSTRAINT "service_bills_sale_fk" FOREIGN KEY ("tenant_id","sale_id") REFERENCES "public"."sales"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_contract_lines" ADD CONSTRAINT "service_contract_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_contract_lines" ADD CONSTRAINT "service_contract_lines_contract_fk" FOREIGN KEY ("tenant_id","contract_id") REFERENCES "public"."service_contracts"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_contract_lines" ADD CONSTRAINT "service_contract_lines_variant_fk" FOREIGN KEY ("tenant_id","variant_id") REFERENCES "public"."product_variants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_contracts" ADD CONSTRAINT "service_contracts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_contracts" ADD CONSTRAINT "service_contracts_technician_id_users_id_fk" FOREIGN KEY ("technician_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_contracts" ADD CONSTRAINT "service_contracts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_contracts" ADD CONSTRAINT "service_contracts_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_contracts" ADD CONSTRAINT "service_contracts_aquarium_fk" FOREIGN KEY ("tenant_id","aquarium_id") REFERENCES "public"."service_aquariums"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_contracts" ADD CONSTRAINT "service_contracts_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_contracts" ADD CONSTRAINT "service_contracts_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouses"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_contracts" ADD CONSTRAINT "service_contracts_fee_variant_fk" FOREIGN KEY ("tenant_id","fee_variant_id") REFERENCES "public"."product_variants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_job_materials" ADD CONSTRAINT "service_job_materials_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_job_materials" ADD CONSTRAINT "service_job_materials_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_job_materials" ADD CONSTRAINT "service_job_materials_job_fk" FOREIGN KEY ("tenant_id","job_id") REFERENCES "public"."service_jobs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_job_materials" ADD CONSTRAINT "service_job_materials_variant_fk" FOREIGN KEY ("tenant_id","variant_id") REFERENCES "public"."product_variants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_job_materials" ADD CONSTRAINT "service_job_materials_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouses"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_job_photos" ADD CONSTRAINT "service_job_photos_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_job_photos" ADD CONSTRAINT "service_job_photos_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_job_photos" ADD CONSTRAINT "service_job_photos_job_fk" FOREIGN KEY ("tenant_id","job_id") REFERENCES "public"."service_jobs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_job_readings" ADD CONSTRAINT "service_job_readings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_job_readings" ADD CONSTRAINT "service_job_readings_job_fk" FOREIGN KEY ("tenant_id","job_id") REFERENCES "public"."service_jobs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_job_technicians" ADD CONSTRAINT "service_job_technicians_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_job_technicians" ADD CONSTRAINT "service_job_technicians_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_job_technicians" ADD CONSTRAINT "service_job_technicians_job_fk" FOREIGN KEY ("tenant_id","job_id") REFERENCES "public"."service_jobs"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_aquarium_fk" FOREIGN KEY ("tenant_id","aquarium_id") REFERENCES "public"."service_aquariums"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_address_fk" FOREIGN KEY ("tenant_id","address_id") REFERENCES "public"."customer_addresses"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouses"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_request_fk" FOREIGN KEY ("tenant_id","request_id") REFERENCES "public"."service_requests"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_quotation_fk" FOREIGN KEY ("tenant_id","quotation_id") REFERENCES "public"."service_quotations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_jobs" ADD CONSTRAINT "service_jobs_contract_fk" FOREIGN KEY ("tenant_id","contract_id") REFERENCES "public"."service_contracts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_quotation_lines" ADD CONSTRAINT "service_quotation_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_quotation_lines" ADD CONSTRAINT "service_quotation_lines_quotation_fk" FOREIGN KEY ("tenant_id","quotation_id") REFERENCES "public"."service_quotations"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_quotation_lines" ADD CONSTRAINT "service_quotation_lines_variant_fk" FOREIGN KEY ("tenant_id","variant_id") REFERENCES "public"."product_variants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_quotations" ADD CONSTRAINT "service_quotations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_quotations" ADD CONSTRAINT "service_quotations_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_quotations" ADD CONSTRAINT "service_quotations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_quotations" ADD CONSTRAINT "service_quotations_request_fk" FOREIGN KEY ("tenant_id","request_id") REFERENCES "public"."service_requests"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_quotations" ADD CONSTRAINT "service_quotations_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_quotations" ADD CONSTRAINT "service_quotations_aquarium_fk" FOREIGN KEY ("tenant_id","aquarium_id") REFERENCES "public"."service_aquariums"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_quotations" ADD CONSTRAINT "service_quotations_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_reports" ADD CONSTRAINT "service_reports_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_reports" ADD CONSTRAINT "service_reports_job_fk" FOREIGN KEY ("tenant_id","job_id") REFERENCES "public"."service_jobs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_requests" ADD CONSTRAINT "service_requests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_requests" ADD CONSTRAINT "service_requests_shared_aquarium_id_customer_aquariums_id_fk" FOREIGN KEY ("shared_aquarium_id") REFERENCES "public"."customer_aquariums"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_requests" ADD CONSTRAINT "service_requests_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_requests" ADD CONSTRAINT "service_requests_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_requests" ADD CONSTRAINT "service_requests_aquarium_fk" FOREIGN KEY ("tenant_id","aquarium_id") REFERENCES "public"."service_aquariums"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_requests" ADD CONSTRAINT "service_requests_address_fk" FOREIGN KEY ("tenant_id","address_id") REFERENCES "public"."customer_addresses"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_requests" ADD CONSTRAINT "service_requests_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_requests" ADD CONSTRAINT "service_requests_crm_link_fk" FOREIGN KEY ("tenant_id","crm_link_id") REFERENCES "public"."customer_crm_links"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_sync_issues" ADD CONSTRAINT "service_sync_issues_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_sync_issues" ADD CONSTRAINT "service_sync_issues_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_sync_issues" ADD CONSTRAINT "service_sync_issues_job_fk" FOREIGN KEY ("tenant_id","job_id") REFERENCES "public"."service_jobs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_sync_issues" ADD CONSTRAINT "service_sync_issues_record_fk" FOREIGN KEY ("tenant_id","work_record_id") REFERENCES "public"."service_work_records"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_sync_issues" ADD CONSTRAINT "service_sync_issues_material_fk" FOREIGN KEY ("tenant_id","material_id") REFERENCES "public"."service_job_materials"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_work_records" ADD CONSTRAINT "service_work_records_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_work_records" ADD CONSTRAINT "service_work_records_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_work_records" ADD CONSTRAINT "service_work_records_job_fk" FOREIGN KEY ("tenant_id","job_id") REFERENCES "public"."service_jobs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "service_aquariums_customer_idx" ON "service_aquariums" USING btree ("tenant_id","customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "service_bills_job_key" ON "service_bills" USING btree ("tenant_id","job_id") WHERE "service_bills"."job_id" is not null and "service_bills"."status" <> 'cancelled';--> statement-breakpoint
CREATE UNIQUE INDEX "service_bills_period_key" ON "service_bills" USING btree ("tenant_id","contract_id","period") WHERE "service_bills"."period" is not null and "service_bills"."status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "service_bills_open_idx" ON "service_bills" USING btree ("tenant_id","branch_id","status");--> statement-breakpoint
CREATE INDEX "service_contracts_customer_idx" ON "service_contracts" USING btree ("tenant_id","customer_id");--> statement-breakpoint
CREATE INDEX "service_contracts_due_idx" ON "service_contracts" USING btree ("status","scheduled_through");--> statement-breakpoint
CREATE INDEX "service_job_materials_job_idx" ON "service_job_materials" USING btree ("tenant_id","job_id");--> statement-breakpoint
CREATE INDEX "service_job_photos_job_idx" ON "service_job_photos" USING btree ("tenant_id","job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "service_job_technicians_one_lead" ON "service_job_technicians" USING btree ("job_id") WHERE "service_job_technicians"."lead";--> statement-breakpoint
CREATE INDEX "service_job_technicians_user_idx" ON "service_job_technicians" USING btree ("tenant_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "service_jobs_contract_visit_key" ON "service_jobs" USING btree ("tenant_id","contract_id","contract_visit_on") WHERE "service_jobs"."contract_id" is not null;--> statement-breakpoint
CREATE INDEX "service_jobs_schedule_idx" ON "service_jobs" USING btree ("tenant_id","scheduled_start");--> statement-breakpoint
CREATE INDEX "service_jobs_customer_idx" ON "service_jobs" USING btree ("tenant_id","customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "service_quotations_one_sent_key" ON "service_quotations" USING btree ("tenant_id","request_id") WHERE "service_quotations"."status" = 'sent';--> statement-breakpoint
CREATE INDEX "service_quotations_customer_idx" ON "service_quotations" USING btree ("tenant_id","customer_id");--> statement-breakpoint
CREATE INDEX "service_requests_customer_idx" ON "service_requests" USING btree ("tenant_id","customer_id");--> statement-breakpoint
CREATE INDEX "service_requests_status_idx" ON "service_requests" USING btree ("tenant_id","status","id");--> statement-breakpoint
CREATE INDEX "service_sync_issues_status_idx" ON "service_sync_issues" USING btree ("tenant_id","status","id");--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_type_check" CHECK ("inventory_movements"."type" in ('opening','adjustment','count','transfer_out','transfer_in','transfer_shortage','receipt','purchase_return','sale','sale_void','sale_return','treatment_use','breeding_use','service_use'));--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_source_check" CHECK ("inventory_movements"."source_type" in ('stock_adjustment','stock_count','stock_transfer','goods_receipt','purchase_return','sale','sale_return','livestock_treatment','fry_feeding','service_job'));--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_sign_check" CHECK ("inventory_movements"."quantity" <> 0 and ("inventory_movements"."value" = 0 or sign("inventory_movements"."value") = sign("inventory_movements"."quantity"))
        and ("inventory_movements"."type" not in ('opening','transfer_in','receipt','sale_void','sale_return') or "inventory_movements"."quantity" > 0)
        and ("inventory_movements"."type" not in ('transfer_out','transfer_shortage','purchase_return','sale','treatment_use','breeding_use','service_use') or "inventory_movements"."quantity" < 0));--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_source_check" CHECK ("journal_entries"."source_type" in ('manual','sale','sale_return','cash_session','pos_exception','customer_payment',
        'customer_account_entry','loyalty_transaction','stock_adjustment','stock_count','stock_transfer','goods_receipt',
        'purchase_return','supplier_invoice','supplier_payment','expense','livestock_batch','livestock_mortality',
        'livestock_write_down','treatment_dose','fry_feeding','fry_cost','fry_release','fry_batch','service_material')
        and (("journal_entries"."source_type" = 'manual') = ("journal_entries"."source_id" is null)));--> statement-breakpoint
ALTER TABLE "user_notifications" ADD CONSTRAINT "user_notifications_kind_check" CHECK ("user_notifications"."kind" in ('reminder','shop_link','crm_link','service_quotation','service_report','system'));