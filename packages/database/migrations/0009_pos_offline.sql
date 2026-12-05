CREATE TABLE "e_journal_files" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"terminal_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"format" text NOT NULL,
	"storage_key" text NOT NULL,
	"bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "e_journal_files_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "e_journal_files_day_key" UNIQUE("terminal_id","business_date","format"),
	CONSTRAINT "e_journal_files_format_check" CHECK ("e_journal_files"."format" in ('txt','csv')),
	CONSTRAINT "e_journal_files_key_check" CHECK ("e_journal_files"."storage_key" like 'tenants/' || "e_journal_files"."tenant_id" || '/%')
);
--> statement-breakpoint
CREATE TABLE "pos_exceptions" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"sale_id" uuid NOT NULL,
	"sale_line_id" uuid,
	"terminal_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"variant_id" uuid,
	"warehouse_id" uuid,
	"quantity" numeric(18, 3),
	"amount" bigint,
	"expected_amount" bigint,
	"resolution" text,
	"note" text,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_exceptions_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "pos_exceptions_kind_check" CHECK ("pos_exceptions"."kind" in ('stock_shortfall','late_sale','price_difference')),
	CONSTRAINT "pos_exceptions_status_check" CHECK ("pos_exceptions"."status" in ('open','resolved')),
	CONSTRAINT "pos_exceptions_resolution_check" CHECK (("pos_exceptions"."status" = 'open' and "pos_exceptions"."resolution" is null and "pos_exceptions"."resolved_at" is null)
        or ("pos_exceptions"."status" = 'resolved' and "pos_exceptions"."resolved_at" is not null
            and "pos_exceptions"."resolution" in ('posted_from_stock','stock_found','acknowledged')
            and ("pos_exceptions"."kind" = 'stock_shortfall') = ("pos_exceptions"."resolution" <> 'acknowledged'))),
	CONSTRAINT "pos_exceptions_shortfall_check" CHECK ("pos_exceptions"."kind" <> 'stock_shortfall' or ("pos_exceptions"."sale_line_id" is not null and "pos_exceptions"."variant_id" is not null
        and "pos_exceptions"."warehouse_id" is not null and "pos_exceptions"."quantity" > 0))
);
--> statement-breakpoint
CREATE TABLE "pos_invoice_blocks" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"terminal_id" uuid NOT NULL,
	"start_no" bigint NOT NULL,
	"end_no" bigint NOT NULL,
	"issued_by" uuid,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_invoice_blocks_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "pos_invoice_blocks_start_key" UNIQUE("terminal_id","start_no"),
	CONSTRAINT "pos_invoice_blocks_range_check" CHECK ("pos_invoice_blocks"."start_no" > 0 and "pos_invoice_blocks"."end_no" >= "pos_invoice_blocks"."start_no")
);
--> statement-breakpoint
CREATE TABLE "pos_number_cancellations" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"terminal_id" uuid NOT NULL,
	"from_no" bigint NOT NULL,
	"to_no" bigint NOT NULL,
	"reason" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_number_cancellations_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "pos_number_cancellations_range_check" CHECK ("pos_number_cancellations"."from_no" > 0 and "pos_number_cancellations"."to_no" >= "pos_number_cancellations"."from_no")
);
--> statement-breakpoint
ALTER TABLE "pos_terminals" ADD COLUMN "offline_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "sold_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "offline" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "client_uuid" uuid;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "synced_by" uuid;--> statement-breakpoint
ALTER TABLE "e_journal_files" ADD CONSTRAINT "e_journal_files_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "e_journal_files" ADD CONSTRAINT "e_journal_files_terminal_fk" FOREIGN KEY ("tenant_id","terminal_id") REFERENCES "public"."pos_terminals"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "e_journal_files" ADD CONSTRAINT "e_journal_files_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_exceptions" ADD CONSTRAINT "pos_exceptions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_exceptions" ADD CONSTRAINT "pos_exceptions_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_exceptions" ADD CONSTRAINT "pos_exceptions_sale_fk" FOREIGN KEY ("tenant_id","sale_id") REFERENCES "public"."sales"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_exceptions" ADD CONSTRAINT "pos_exceptions_sale_line_fk" FOREIGN KEY ("tenant_id","sale_line_id") REFERENCES "public"."sale_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_exceptions" ADD CONSTRAINT "pos_exceptions_terminal_fk" FOREIGN KEY ("tenant_id","terminal_id") REFERENCES "public"."pos_terminals"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_exceptions" ADD CONSTRAINT "pos_exceptions_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_exceptions" ADD CONSTRAINT "pos_exceptions_variant_fk" FOREIGN KEY ("tenant_id","variant_id") REFERENCES "public"."product_variants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_exceptions" ADD CONSTRAINT "pos_exceptions_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouses"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_invoice_blocks" ADD CONSTRAINT "pos_invoice_blocks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_invoice_blocks" ADD CONSTRAINT "pos_invoice_blocks_issued_by_users_id_fk" FOREIGN KEY ("issued_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_invoice_blocks" ADD CONSTRAINT "pos_invoice_blocks_terminal_fk" FOREIGN KEY ("tenant_id","terminal_id") REFERENCES "public"."pos_terminals"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_number_cancellations" ADD CONSTRAINT "pos_number_cancellations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_number_cancellations" ADD CONSTRAINT "pos_number_cancellations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_number_cancellations" ADD CONSTRAINT "pos_number_cancellations_terminal_fk" FOREIGN KEY ("tenant_id","terminal_id") REFERENCES "public"."pos_terminals"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pos_exceptions_status_idx" ON "pos_exceptions" USING btree ("tenant_id","status","id");--> statement-breakpoint
CREATE INDEX "pos_number_cancellations_terminal_idx" ON "pos_number_cancellations" USING btree ("terminal_id","from_no");--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_synced_by_users_id_fk" FOREIGN KEY ("synced_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_client_uuid_key" UNIQUE("tenant_id","client_uuid");