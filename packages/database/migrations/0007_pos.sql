CREATE TABLE "cash_movements" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount" bigint NOT NULL,
	"reason" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_movements_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "cash_movements_kind_check" CHECK ("cash_movements"."kind" in ('pay_in','pay_out')),
	CONSTRAINT "cash_movements_amount_check" CHECK ("cash_movements"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "cash_sessions" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"terminal_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"opening_float" bigint NOT NULL,
	"opened_by" uuid,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_by" uuid,
	"closed_at" timestamp with time zone,
	"expected_cash" bigint,
	"counted_cash" bigint,
	"note" text,
	CONSTRAINT "cash_sessions_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "cash_sessions_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "cash_sessions_status_check" CHECK ("cash_sessions"."status" in ('open','closed')),
	CONSTRAINT "cash_sessions_float_check" CHECK ("cash_sessions"."opening_float" >= 0 and coalesce("cash_sessions"."counted_cash", 0) >= 0),
	CONSTRAINT "cash_sessions_closed_check" CHECK (("cash_sessions"."status" = 'open') = ("cash_sessions"."closed_at" is null) and ("cash_sessions"."status" = 'open' or "cash_sessions"."counted_cash" is not null))
);
--> statement-breakpoint
CREATE TABLE "pos_settings" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"registered_name" text,
	"tin" text,
	"business_address" text,
	"vat_registered" boolean DEFAULT false NOT NULL,
	"vat_rate_bp" integer DEFAULT 1200 NOT NULL,
	"sc_pwd_enabled" boolean DEFAULT false NOT NULL,
	"sc_pwd_rate_bp" integer DEFAULT 2000 NOT NULL,
	"payment_methods" text[] DEFAULT array['cash','card','gcash','maya','qrph','bank_transfer'] NOT NULL,
	"receipt_footer" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_settings_rates_check" CHECK ("pos_settings"."vat_rate_bp" between 0 and 10000 and "pos_settings"."sc_pwd_rate_bp" between 0 and 10000),
	CONSTRAINT "pos_settings_methods_check" CHECK ("pos_settings"."payment_methods" <@ array['cash','card','gcash','maya','qrph','bank_transfer','other'] and 'cash' = any("pos_settings"."payment_methods"))
);
--> statement-breakpoint
CREATE TABLE "pos_terminal_sequences" (
	"tenant_id" uuid NOT NULL,
	"terminal_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"last_value" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "pos_terminal_sequences_terminal_id_kind_pk" PRIMARY KEY("terminal_id","kind"),
	CONSTRAINT "pos_terminal_sequences_kind_check" CHECK ("pos_terminal_sequences"."kind" in ('invoice','return','z'))
);
--> statement-breakpoint
CREATE TABLE "pos_terminals" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"machine_id" text,
	"serial_number" text,
	"ptu_number" text,
	"ptu_date" date,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_terminals_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "pos_terminals_tenant_code_key" UNIQUE("tenant_id","code"),
	CONSTRAINT "pos_terminals_status_check" CHECK ("pos_terminals"."status" in ('active','retired'))
);
--> statement-breakpoint
CREATE TABLE "promotions" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"value" bigint NOT NULL,
	"scope" text NOT NULL,
	"target_id" uuid,
	"min_quantity" numeric(18, 3) DEFAULT '1' NOT NULL,
	"starts_on" date,
	"ends_on" date,
	"branch_id" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "promotions_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "promotions_kind_check" CHECK ("promotions"."kind" in ('percent','amount')),
	CONSTRAINT "promotions_value_check" CHECK ("promotions"."value" > 0 and ("promotions"."kind" <> 'percent' or "promotions"."value" <= 10000)),
	CONSTRAINT "promotions_scope_check" CHECK ("promotions"."scope" in ('all','category','product','variant')),
	CONSTRAINT "promotions_target_check" CHECK (("promotions"."scope" = 'all') = ("promotions"."target_id" is null)),
	CONSTRAINT "promotions_status_check" CHECK ("promotions"."status" in ('active','archived')),
	CONSTRAINT "promotions_dates_check" CHECK ("promotions"."starts_on" is null or "promotions"."ends_on" is null or "promotions"."starts_on" <= "promotions"."ends_on"),
	CONSTRAINT "promotions_min_quantity_check" CHECK ("promotions"."min_quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "sale_lines" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"variant_id" uuid NOT NULL,
	"sku" text NOT NULL,
	"description" text NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"unit_price" bigint NOT NULL,
	"gross" bigint NOT NULL,
	"discount_kind" text NOT NULL,
	"promotion_id" uuid,
	"discount" bigint NOT NULL,
	"vat_exemption" bigint NOT NULL,
	"net" bigint NOT NULL,
	"tax_class" text NOT NULL,
	"vatable" bigint NOT NULL,
	"vat" bigint NOT NULL,
	"vat_exempt" bigint NOT NULL,
	"zero_rated" bigint NOT NULL,
	CONSTRAINT "sale_lines_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "sale_lines_line_key" UNIQUE("sale_id","line_no"),
	CONSTRAINT "sale_lines_discount_kind_check" CHECK ("sale_lines"."discount_kind" in ('none','promotion','manual','sc_pwd')),
	CONSTRAINT "sale_lines_tax_class_check" CHECK ("sale_lines"."tax_class" in ('vat','vat_exempt','zero_rated')),
	CONSTRAINT "sale_lines_amounts_check" CHECK ("sale_lines"."quantity" > 0 and "sale_lines"."unit_price" >= 0 and "sale_lines"."discount" >= 0 and "sale_lines"."vat_exemption" >= 0
        and "sale_lines"."gross" - "sale_lines"."discount" - "sale_lines"."vat_exemption" = "sale_lines"."net" and "sale_lines"."net" >= 0
        and "sale_lines"."vatable" + "sale_lines"."vat" + "sale_lines"."vat_exempt" + "sale_lines"."zero_rated" <= "sale_lines"."net")
);
--> statement-breakpoint
CREATE TABLE "sale_payments" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"method" text NOT NULL,
	"amount" bigint NOT NULL,
	"tendered" bigint NOT NULL,
	"reference" text,
	CONSTRAINT "sale_payments_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "sale_payments_method_check" CHECK ("sale_payments"."method" in ('cash','card','gcash','maya','qrph','bank_transfer','other')),
	CONSTRAINT "sale_payments_amount_check" CHECK ("sale_payments"."amount" >= 0 and "sale_payments"."tendered" >= "sale_payments"."amount" and ("sale_payments"."method" = 'cash' or "sale_payments"."tendered" = "sale_payments"."amount"))
);
--> statement-breakpoint
CREATE TABLE "sale_return_lines" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"return_id" uuid NOT NULL,
	"sale_line_id" uuid NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"amount" bigint NOT NULL,
	"vatable" bigint NOT NULL,
	"vat" bigint NOT NULL,
	"vat_exempt" bigint NOT NULL,
	"zero_rated" bigint NOT NULL,
	"restock" boolean NOT NULL,
	CONSTRAINT "sale_return_lines_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "sale_return_lines_amounts_check" CHECK ("sale_return_lines"."quantity" > 0 and "sale_return_lines"."amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sale_returns" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"terminal_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"return_no" bigint NOT NULL,
	"reason" text NOT NULL,
	"refund_method" text NOT NULL,
	"refund_reference" text,
	"refund_total" bigint NOT NULL,
	"vatable_sales" bigint NOT NULL,
	"vat_amount" bigint NOT NULL,
	"vat_exempt_sales" bigint NOT NULL,
	"zero_rated_sales" bigint NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sale_returns_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "sale_returns_number_key" UNIQUE("terminal_id","return_no"),
	CONSTRAINT "sale_returns_method_check" CHECK ("sale_returns"."refund_method" in ('cash','card','gcash','maya','qrph','bank_transfer','other')),
	CONSTRAINT "sale_returns_total_check" CHECK ("sale_returns"."refund_total" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sales" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"terminal_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"invoice_no" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"customer_name" text,
	"customer_tin" text,
	"customer_address" text,
	"sc_pwd_kind" text,
	"sc_pwd_id_number" text,
	"sc_pwd_name" text,
	"sc_pwd_tin" text,
	"subtotal" bigint NOT NULL,
	"discount_total" bigint NOT NULL,
	"sc_pwd_discount" bigint NOT NULL,
	"vat_exemption" bigint NOT NULL,
	"vatable_sales" bigint NOT NULL,
	"vat_amount" bigint NOT NULL,
	"vat_exempt_sales" bigint NOT NULL,
	"zero_rated_sales" bigint NOT NULL,
	"total" bigint NOT NULL,
	"tendered" bigint NOT NULL,
	"change" bigint NOT NULL,
	"status" text DEFAULT 'completed' NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "sales_invoice_key" UNIQUE("terminal_id","invoice_no"),
	CONSTRAINT "sales_status_check" CHECK ("sales"."status" in ('completed','voided')),
	CONSTRAINT "sales_sc_pwd_check" CHECK ("sales"."sc_pwd_kind" is null or "sales"."sc_pwd_kind" in ('senior','pwd')),
	CONSTRAINT "sales_amounts_check" CHECK ("sales"."total" >= 0 and "sales"."subtotal" - "sales"."discount_total" - "sales"."vat_exemption" = "sales"."total"
        and "sales"."vatable_sales" + "sales"."vat_amount" + "sales"."vat_exempt_sales" + "sales"."zero_rated_sales" <= "sales"."total"
        and "sales"."tendered" - "sales"."change" = "sales"."total" and "sales"."change" >= 0),
	CONSTRAINT "sales_void_check" CHECK (("sales"."status" = 'voided') = ("sales"."voided_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "z_readings" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"terminal_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"z_no" bigint NOT NULL,
	"business_date" date NOT NULL,
	"last_invoice_no" bigint NOT NULL,
	"last_return_no" bigint NOT NULL,
	"totals" jsonb NOT NULL,
	"net_sales" bigint NOT NULL,
	"opening_grand_total" bigint NOT NULL,
	"closing_grand_total" bigint NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "z_readings_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "z_readings_number_key" UNIQUE("terminal_id","z_no"),
	CONSTRAINT "z_readings_grand_total_check" CHECK ("z_readings"."closing_grand_total" = "z_readings"."opening_grand_total" + "z_readings"."net_sales")
);
--> statement-breakpoint
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_type_check";--> statement-breakpoint
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_source_check";--> statement-breakpoint
ALTER TABLE "inventory_movements" DROP CONSTRAINT "inventory_movements_sign_check";--> statement-breakpoint
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_session_fk" FOREIGN KEY ("tenant_id","session_id") REFERENCES "public"."cash_sessions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_opened_by_users_id_fk" FOREIGN KEY ("opened_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_terminal_fk" FOREIGN KEY ("tenant_id","terminal_id") REFERENCES "public"."pos_terminals"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_settings" ADD CONSTRAINT "pos_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_terminal_sequences" ADD CONSTRAINT "pos_terminal_sequences_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_terminal_sequences" ADD CONSTRAINT "pos_terminal_sequences_terminal_fk" FOREIGN KEY ("tenant_id","terminal_id") REFERENCES "public"."pos_terminals"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_terminals" ADD CONSTRAINT "pos_terminals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_terminals" ADD CONSTRAINT "pos_terminals_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_terminals" ADD CONSTRAINT "pos_terminals_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouses"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_sale_fk" FOREIGN KEY ("tenant_id","sale_id") REFERENCES "public"."sales"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_variant_fk" FOREIGN KEY ("tenant_id","variant_id") REFERENCES "public"."product_variants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_promotion_fk" FOREIGN KEY ("tenant_id","promotion_id") REFERENCES "public"."promotions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_sale_fk" FOREIGN KEY ("tenant_id","sale_id") REFERENCES "public"."sales"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_return_lines" ADD CONSTRAINT "sale_return_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_return_lines" ADD CONSTRAINT "sale_return_lines_return_fk" FOREIGN KEY ("tenant_id","return_id") REFERENCES "public"."sale_returns"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_return_lines" ADD CONSTRAINT "sale_return_lines_sale_line_fk" FOREIGN KEY ("tenant_id","sale_line_id") REFERENCES "public"."sale_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_sale_fk" FOREIGN KEY ("tenant_id","sale_id") REFERENCES "public"."sales"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_terminal_fk" FOREIGN KEY ("tenant_id","terminal_id") REFERENCES "public"."pos_terminals"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_session_fk" FOREIGN KEY ("tenant_id","session_id") REFERENCES "public"."cash_sessions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouses"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_terminal_fk" FOREIGN KEY ("tenant_id","terminal_id") REFERENCES "public"."pos_terminals"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_session_fk" FOREIGN KEY ("tenant_id","session_id") REFERENCES "public"."cash_sessions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouses"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "z_readings" ADD CONSTRAINT "z_readings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "z_readings" ADD CONSTRAINT "z_readings_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "z_readings" ADD CONSTRAINT "z_readings_terminal_fk" FOREIGN KEY ("tenant_id","terminal_id") REFERENCES "public"."pos_terminals"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "z_readings" ADD CONSTRAINT "z_readings_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cash_movements_session_idx" ON "cash_movements" USING btree ("session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "cash_sessions_one_open" ON "cash_sessions" USING btree ("terminal_id") WHERE "cash_sessions"."status" = 'open';--> statement-breakpoint
CREATE INDEX "cash_sessions_terminal_idx" ON "cash_sessions" USING btree ("tenant_id","terminal_id","id");--> statement-breakpoint
CREATE INDEX "promotions_status_idx" ON "promotions" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE INDEX "sale_payments_sale_idx" ON "sale_payments" USING btree ("sale_id");--> statement-breakpoint
CREATE INDEX "sale_return_lines_return_idx" ON "sale_return_lines" USING btree ("return_id");--> statement-breakpoint
CREATE INDEX "sale_return_lines_sale_line_idx" ON "sale_return_lines" USING btree ("sale_line_id");--> statement-breakpoint
CREATE INDEX "sale_returns_sale_idx" ON "sale_returns" USING btree ("sale_id");--> statement-breakpoint
CREATE INDEX "sale_returns_session_idx" ON "sale_returns" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "sales_session_idx" ON "sales" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "sales_branch_idx" ON "sales" USING btree ("tenant_id","branch_id","id");--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_type_check" CHECK ("inventory_movements"."type" in ('opening','adjustment','count','transfer_out','transfer_in','transfer_shortage','receipt','purchase_return','sale','sale_void','sale_return'));--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_source_check" CHECK ("inventory_movements"."source_type" in ('stock_adjustment','stock_count','stock_transfer','goods_receipt','purchase_return','sale','sale_return'));--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_sign_check" CHECK ("inventory_movements"."quantity" <> 0 and ("inventory_movements"."value" = 0 or sign("inventory_movements"."value") = sign("inventory_movements"."quantity"))
        and ("inventory_movements"."type" not in ('opening','transfer_in','receipt','sale_void','sale_return') or "inventory_movements"."quantity" > 0)
        and ("inventory_movements"."type" not in ('transfer_out','transfer_shortage','purchase_return','sale') or "inventory_movements"."quantity" < 0));