CREATE TABLE "customer_account_entries" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount" bigint NOT NULL,
	"sale_id" uuid,
	"return_id" uuid,
	"payment_id" uuid,
	"applies_to_entry_id" uuid,
	"due_date" date,
	"reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_account_entries_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "customer_account_entries_kind_check" CHECK (("customer_account_entries"."kind" = 'charge' and "customer_account_entries"."amount" > 0 and "customer_account_entries"."sale_id" is not null and "customer_account_entries"."due_date" is not null)
        or ("customer_account_entries"."kind" = 'void' and "customer_account_entries"."amount" < 0 and "customer_account_entries"."sale_id" is not null and "customer_account_entries"."applies_to_entry_id" is not null)
        or ("customer_account_entries"."kind" = 'return_credit' and "customer_account_entries"."amount" < 0 and "customer_account_entries"."return_id" is not null and "customer_account_entries"."applies_to_entry_id" is not null)
        or ("customer_account_entries"."kind" = 'payment' and "customer_account_entries"."amount" < 0 and "customer_account_entries"."payment_id" is not null)
        or ("customer_account_entries"."kind" = 'payment_void' and "customer_account_entries"."amount" > 0 and "customer_account_entries"."payment_id" is not null)
        or ("customer_account_entries"."kind" in ('adjustment','opening') and "customer_account_entries"."amount" > 0 and "customer_account_entries"."due_date" is not null and "customer_account_entries"."applies_to_entry_id" is null)
        or ("customer_account_entries"."kind" = 'adjustment' and "customer_account_entries"."amount" < 0 and "customer_account_entries"."applies_to_entry_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "customer_addresses" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"label" text,
	"line1" text NOT NULL,
	"line2" text,
	"city" text,
	"province" text,
	"postal_code" text,
	"country" char(2) DEFAULT 'PH' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_addresses_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "customer_balances" (
	"customer_id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"points" bigint DEFAULT 0 NOT NULL,
	"account" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "customer_payment_allocations" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"entry_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	CONSTRAINT "customer_payment_allocations_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "customer_payment_allocations_key" UNIQUE("payment_id","entry_id"),
	CONSTRAINT "customer_payment_allocations_amount_check" CHECK ("customer_payment_allocations"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "customer_payments" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"customer_id" uuid NOT NULL,
	"branch_id" uuid,
	"received_on" date NOT NULL,
	"method" text NOT NULL,
	"reference" text,
	"amount" bigint NOT NULL,
	"note" text,
	"status" text DEFAULT 'posted' NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_payments_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "customer_payments_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "customer_payments_method_check" CHECK ("customer_payments"."method" in ('cash','card','gcash','maya','qrph','bank_transfer','check','other')),
	CONSTRAINT "customer_payments_amount_check" CHECK ("customer_payments"."amount" > 0),
	CONSTRAINT "customer_payments_status_check" CHECK ("customer_payments"."status" in ('posted','voided')),
	CONSTRAINT "customer_payments_void_check" CHECK (("customer_payments"."status" = 'voided') = ("customer_payments"."voided_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "customers" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'individual' NOT NULL,
	"contact_name" text,
	"email" text,
	"phone" text,
	"tin" text,
	"classification" text DEFAULT 'retail' NOT NULL,
	"preferred_channel" text DEFAULT 'none' NOT NULL,
	"marketing_opt_in" boolean DEFAULT false NOT NULL,
	"marketing_opt_in_at" timestamp with time zone,
	"notes" text,
	"price_list_id" uuid,
	"credit_limit" bigint,
	"payment_terms_days" integer DEFAULT 0 NOT NULL,
	"credit_hold" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customers_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "customers_tenant_code_key" UNIQUE("tenant_id","code"),
	CONSTRAINT "customers_tenant_email_key" UNIQUE("tenant_id","email"),
	CONSTRAINT "customers_kind_check" CHECK ("customers"."kind" in ('individual','business')),
	CONSTRAINT "customers_classification_check" CHECK ("customers"."classification" in ('retail','wholesale','vip','breeder','reseller','other')),
	CONSTRAINT "customers_channel_check" CHECK ("customers"."preferred_channel" in ('none','email','sms','phone','messenger')),
	CONSTRAINT "customers_status_check" CHECK ("customers"."status" in ('active','archived')),
	CONSTRAINT "customers_credit_check" CHECK (coalesce("customers"."credit_limit", 0) >= 0 and "customers"."payment_terms_days" between 0 and 365),
	CONSTRAINT "customers_email_check" CHECK ("customers"."email" is null or "customers"."email" = lower("customers"."email"))
);
--> statement-breakpoint
CREATE TABLE "loyalty_settings" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"earn_amount" bigint DEFAULT 10000 NOT NULL,
	"point_value" bigint DEFAULT 100 NOT NULL,
	"expiry_months" integer,
	"min_redeem_points" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loyalty_settings_values_check" CHECK ("loyalty_settings"."earn_amount" > 0 and "loyalty_settings"."point_value" > 0 and "loyalty_settings"."min_redeem_points" >= 0
        and ("loyalty_settings"."expiry_months" is null or "loyalty_settings"."expiry_months" between 1 and 120))
);
--> statement-breakpoint
CREATE TABLE "loyalty_transactions" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"points" bigint NOT NULL,
	"sale_id" uuid,
	"return_id" uuid,
	"reason" text,
	"expires_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loyalty_transactions_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "loyalty_transactions_kind_check" CHECK (("loyalty_transactions"."kind" in ('earn','redeem_refund','opening') and "loyalty_transactions"."points" > 0)
        or ("loyalty_transactions"."kind" in ('redeem','earn_reversal','expiry') and "loyalty_transactions"."points" < 0)
        or ("loyalty_transactions"."kind" = 'adjustment' and "loyalty_transactions"."points" <> 0)),
	CONSTRAINT "loyalty_transactions_source_check" CHECK (("loyalty_transactions"."kind" in ('earn','redeem') and "loyalty_transactions"."sale_id" is not null)
        or ("loyalty_transactions"."kind" in ('earn_reversal','redeem_refund') and "loyalty_transactions"."sale_id" is not null)
        or ("loyalty_transactions"."kind" in ('adjustment','opening','expiry') and "loyalty_transactions"."sale_id" is null and "loyalty_transactions"."return_id" is null))
);
--> statement-breakpoint
CREATE TABLE "price_list_items" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"price_list_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"min_quantity" numeric(18, 3) DEFAULT '1' NOT NULL,
	"price" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_list_items_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "price_list_items_tier_key" UNIQUE("price_list_id","variant_id","min_quantity"),
	CONSTRAINT "price_list_items_amounts_check" CHECK ("price_list_items"."price" >= 0 and "price_list_items"."min_quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "price_lists" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_lists_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "price_lists_tenant_name_key" UNIQUE("tenant_id","name"),
	CONSTRAINT "price_lists_status_check" CHECK ("price_lists"."status" in ('active','archived'))
);
--> statement-breakpoint
ALTER TABLE "sale_payments" DROP CONSTRAINT "sale_payments_method_check";--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "price_list_id" uuid;--> statement-breakpoint
ALTER TABLE "sale_returns" ADD COLUMN "points_refund" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sale_returns" ADD COLUMN "points_returned" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sale_returns" ADD COLUMN "account_refund" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sale_returns" ADD COLUMN "points_reversed" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "customer_id" uuid;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "points_earned" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "points_redeemed" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_account_entries" ADD CONSTRAINT "customer_account_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_account_entries" ADD CONSTRAINT "customer_account_entries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_account_entries" ADD CONSTRAINT "customer_account_entries_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_account_entries" ADD CONSTRAINT "customer_account_entries_sale_fk" FOREIGN KEY ("tenant_id","sale_id") REFERENCES "public"."sales"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_account_entries" ADD CONSTRAINT "customer_account_entries_return_fk" FOREIGN KEY ("tenant_id","return_id") REFERENCES "public"."sale_returns"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_account_entries" ADD CONSTRAINT "customer_account_entries_payment_fk" FOREIGN KEY ("tenant_id","payment_id") REFERENCES "public"."customer_payments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_account_entries" ADD CONSTRAINT "customer_account_entries_applies_fk" FOREIGN KEY ("tenant_id","applies_to_entry_id") REFERENCES "public"."customer_account_entries"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_addresses" ADD CONSTRAINT "customer_addresses_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_addresses" ADD CONSTRAINT "customer_addresses_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_balances" ADD CONSTRAINT "customer_balances_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_balances" ADD CONSTRAINT "customer_balances_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_payment_allocations" ADD CONSTRAINT "customer_payment_allocations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_payment_allocations" ADD CONSTRAINT "customer_payment_allocations_payment_fk" FOREIGN KEY ("tenant_id","payment_id") REFERENCES "public"."customer_payments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_payment_allocations" ADD CONSTRAINT "customer_payment_allocations_entry_fk" FOREIGN KEY ("tenant_id","entry_id") REFERENCES "public"."customer_account_entries"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_payments" ADD CONSTRAINT "customer_payments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_payments" ADD CONSTRAINT "customer_payments_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_payments" ADD CONSTRAINT "customer_payments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_payments" ADD CONSTRAINT "customer_payments_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_payments" ADD CONSTRAINT "customer_payments_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_price_list_fk" FOREIGN KEY ("tenant_id","price_list_id") REFERENCES "public"."price_lists"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_settings" ADD CONSTRAINT "loyalty_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_transactions" ADD CONSTRAINT "loyalty_transactions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_transactions" ADD CONSTRAINT "loyalty_transactions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_transactions" ADD CONSTRAINT "loyalty_transactions_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_transactions" ADD CONSTRAINT "loyalty_transactions_sale_fk" FOREIGN KEY ("tenant_id","sale_id") REFERENCES "public"."sales"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_transactions" ADD CONSTRAINT "loyalty_transactions_return_fk" FOREIGN KEY ("tenant_id","return_id") REFERENCES "public"."sale_returns"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_list_items" ADD CONSTRAINT "price_list_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_list_items" ADD CONSTRAINT "price_list_items_list_fk" FOREIGN KEY ("tenant_id","price_list_id") REFERENCES "public"."price_lists"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_list_items" ADD CONSTRAINT "price_list_items_variant_fk" FOREIGN KEY ("tenant_id","variant_id") REFERENCES "public"."product_variants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_lists" ADD CONSTRAINT "price_lists_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "customer_account_entries_customer_idx" ON "customer_account_entries" USING btree ("tenant_id","customer_id","id");--> statement-breakpoint
CREATE INDEX "customer_account_entries_applies_idx" ON "customer_account_entries" USING btree ("applies_to_entry_id");--> statement-breakpoint
CREATE INDEX "customer_account_entries_sale_idx" ON "customer_account_entries" USING btree ("sale_id");--> statement-breakpoint
CREATE INDEX "customer_addresses_customer_idx" ON "customer_addresses" USING btree ("tenant_id","customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_addresses_one_default" ON "customer_addresses" USING btree ("customer_id") WHERE "customer_addresses"."is_default";--> statement-breakpoint
CREATE INDEX "customer_payment_allocations_entry_idx" ON "customer_payment_allocations" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "customer_payments_customer_idx" ON "customer_payments" USING btree ("tenant_id","customer_id","id");--> statement-breakpoint
CREATE INDEX "customers_name_idx" ON "customers" USING btree ("tenant_id","name");--> statement-breakpoint
CREATE INDEX "customers_phone_idx" ON "customers" USING btree ("tenant_id","phone");--> statement-breakpoint
CREATE INDEX "loyalty_transactions_customer_idx" ON "loyalty_transactions" USING btree ("tenant_id","customer_id","id");--> statement-breakpoint
CREATE INDEX "loyalty_transactions_sale_idx" ON "loyalty_transactions" USING btree ("sale_id");--> statement-breakpoint
CREATE INDEX "price_list_items_variant_idx" ON "price_list_items" USING btree ("tenant_id","variant_id");--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_price_list_fk" FOREIGN KEY ("tenant_id","price_list_id") REFERENCES "public"."price_lists"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sales_customer_idx" ON "sales" USING btree ("tenant_id","customer_id","id");--> statement-breakpoint
ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_method_check" CHECK ("sale_payments"."method" in ('cash','card','gcash','maya','qrph','bank_transfer','other','points','account'));--> statement-breakpoint
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_split_check" CHECK ("sale_returns"."points_refund" >= 0 and "sale_returns"."account_refund" >= 0 and "sale_returns"."points_returned" >= 0 and "sale_returns"."points_reversed" >= 0
        and "sale_returns"."points_refund" + "sale_returns"."account_refund" <= "sale_returns"."refund_total"
        and ("sale_returns"."points_refund" = 0) = ("sale_returns"."points_returned" = 0));--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_points_check" CHECK ("sales"."points_earned" >= 0 and "sales"."points_redeemed" >= 0
        and ("sales"."customer_id" is not null or ("sales"."points_earned" = 0 and "sales"."points_redeemed" = 0)));