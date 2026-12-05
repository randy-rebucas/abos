CREATE TABLE "expense_categories" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"account_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_categories_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "expense_categories_tenant_name_key" UNIQUE("tenant_id","name"),
	CONSTRAINT "expense_categories_status_check" CHECK ("expense_categories"."status" in ('active','archived'))
);
--> statement-breakpoint
CREATE TABLE "expenses" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"expense_date" date NOT NULL,
	"branch_id" uuid,
	"category_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"supplier_id" uuid,
	"payee" text,
	"description" text NOT NULL,
	"reference" text,
	"amount" bigint NOT NULL,
	"vat_amount" bigint DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"due_date" date,
	"paid_on" date,
	"paid_from_account_id" uuid,
	"paid_by" uuid,
	"receipt_key" text,
	"receipt_content_type" text,
	"void_reason" text,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expenses_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "expenses_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "expenses_status_check" CHECK ("expenses"."status" in ('unpaid','paid','voided')),
	CONSTRAINT "expenses_amount_check" CHECK ("expenses"."amount" > 0 and "expenses"."vat_amount" >= 0 and "expenses"."vat_amount" < "expenses"."amount"),
	CONSTRAINT "expenses_paid_check" CHECK (("expenses"."paid_on" is null) = ("expenses"."paid_from_account_id" is null) and ("expenses"."status" <> 'paid' or "expenses"."paid_on" is not null)),
	CONSTRAINT "expenses_void_check" CHECK (("expenses"."status" = 'voided') = ("expenses"."voided_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "finance_settings" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"locked_through" date,
	"fiscal_year_start_month" integer DEFAULT 1 NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_settings_month_check" CHECK ("finance_settings"."fiscal_year_start_month" between 1 and 12),
	CONSTRAINT "finance_settings_lock_check" CHECK ("finance_settings"."locked_through" is null or "finance_settings"."locked_through" = (date_trunc('month', "finance_settings"."locked_through") + interval '1 month - 1 day')::date)
);
--> statement-breakpoint
CREATE TABLE "gl_accounts" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"subtype" text NOT NULL,
	"system_key" text,
	"description" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gl_accounts_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "gl_accounts_tenant_code_key" UNIQUE("tenant_id","code"),
	CONSTRAINT "gl_accounts_type_check" CHECK ("gl_accounts"."type" in ('asset','liability','equity','revenue','expense')),
	CONSTRAINT "gl_accounts_subtype_check" CHECK (("gl_accounts"."type" = 'asset' and "gl_accounts"."subtype" in ('cash','receivable','inventory','other_current_asset','fixed_asset','other_asset'))
        or ("gl_accounts"."type" = 'liability' and "gl_accounts"."subtype" in ('current_liability','long_term_liability'))
        or ("gl_accounts"."type" = 'equity' and "gl_accounts"."subtype" = 'equity')
        or ("gl_accounts"."type" = 'revenue' and "gl_accounts"."subtype" in ('revenue','other_income'))
        or ("gl_accounts"."type" = 'expense' and "gl_accounts"."subtype" in ('cogs','operating_expense','other_expense'))),
	CONSTRAINT "gl_accounts_status_check" CHECK ("gl_accounts"."status" in ('active','archived'))
);
--> statement-breakpoint
CREATE TABLE "journal_entries" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"entry_date" date NOT NULL,
	"original_date" date,
	"source_type" text NOT NULL,
	"source_id" uuid,
	"source_event" text NOT NULL,
	"memo" text,
	"reverses_entry_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "journal_entries_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "journal_entries_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "journal_entries_source_check" CHECK ("journal_entries"."source_type" in ('manual','sale','sale_return','cash_session','pos_exception','customer_payment',
        'customer_account_entry','loyalty_transaction','stock_adjustment','stock_count','stock_transfer','goods_receipt',
        'purchase_return','supplier_invoice','supplier_payment','expense')
        and (("journal_entries"."source_type" = 'manual') = ("journal_entries"."source_id" is null)))
);
--> statement-breakpoint
CREATE TABLE "journal_entry_lines" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"entry_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"entry_date" date NOT NULL,
	"account_id" uuid NOT NULL,
	"branch_id" uuid,
	"debit" bigint DEFAULT 0 NOT NULL,
	"credit" bigint DEFAULT 0 NOT NULL,
	"memo" text,
	"customer_id" uuid,
	"supplier_id" uuid,
	CONSTRAINT "journal_entry_lines_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "journal_entry_lines_line_key" UNIQUE("entry_id","line_no"),
	CONSTRAINT "journal_entry_lines_amount_check" CHECK ("journal_entry_lines"."debit" >= 0 and "journal_entry_lines"."credit" >= 0 and ("journal_entry_lines"."debit" > 0) <> ("journal_entry_lines"."credit" > 0))
);
--> statement-breakpoint
CREATE TABLE "supplier_payment_allocations" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	CONSTRAINT "supplier_payment_allocations_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "supplier_payment_allocations_key" UNIQUE("payment_id","invoice_id"),
	CONSTRAINT "supplier_payment_allocations_amount_check" CHECK ("supplier_payment_allocations"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "supplier_payment_credits" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"return_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	CONSTRAINT "supplier_payment_credits_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "supplier_payment_credits_key" UNIQUE("payment_id","return_id"),
	CONSTRAINT "supplier_payment_credits_amount_check" CHECK ("supplier_payment_credits"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "supplier_payments" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"supplier_id" uuid NOT NULL,
	"paid_on" date NOT NULL,
	"method" text NOT NULL,
	"paid_from_account_id" uuid,
	"reference" text,
	"amount" bigint NOT NULL,
	"credits_used" bigint DEFAULT 0 NOT NULL,
	"note" text,
	"status" text DEFAULT 'posted' NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_payments_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "supplier_payments_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "supplier_payments_method_check" CHECK ("supplier_payments"."method" in ('cash','bank_transfer','check','gcash','maya','other')),
	CONSTRAINT "supplier_payments_amount_check" CHECK ("supplier_payments"."amount" >= 0 and "supplier_payments"."credits_used" >= 0 and "supplier_payments"."amount" + "supplier_payments"."credits_used" > 0
        and ("supplier_payments"."amount" = 0) = ("supplier_payments"."paid_from_account_id" is null)),
	CONSTRAINT "supplier_payments_status_check" CHECK ("supplier_payments"."status" in ('posted','voided')),
	CONSTRAINT "supplier_payments_void_check" CHECK (("supplier_payments"."status" = 'voided') = ("supplier_payments"."voided_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD COLUMN "supplier_invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_categories" ADD CONSTRAINT "expense_categories_account_fk" FOREIGN KEY ("tenant_id","account_id") REFERENCES "public"."gl_accounts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_paid_by_users_id_fk" FOREIGN KEY ("paid_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_category_fk" FOREIGN KEY ("tenant_id","category_id") REFERENCES "public"."expense_categories"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_account_fk" FOREIGN KEY ("tenant_id","account_id") REFERENCES "public"."gl_accounts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_paid_from_fk" FOREIGN KEY ("tenant_id","paid_from_account_id") REFERENCES "public"."gl_accounts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_settings" ADD CONSTRAINT "finance_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_settings" ADD CONSTRAINT "finance_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gl_accounts" ADD CONSTRAINT "gl_accounts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_reverses_fk" FOREIGN KEY ("tenant_id","reverses_entry_id") REFERENCES "public"."journal_entries"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entry_lines" ADD CONSTRAINT "journal_entry_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entry_lines" ADD CONSTRAINT "journal_entry_lines_entry_fk" FOREIGN KEY ("tenant_id","entry_id") REFERENCES "public"."journal_entries"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entry_lines" ADD CONSTRAINT "journal_entry_lines_account_fk" FOREIGN KEY ("tenant_id","account_id") REFERENCES "public"."gl_accounts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entry_lines" ADD CONSTRAINT "journal_entry_lines_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entry_lines" ADD CONSTRAINT "journal_entry_lines_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entry_lines" ADD CONSTRAINT "journal_entry_lines_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_payment_fk" FOREIGN KEY ("tenant_id","payment_id") REFERENCES "public"."supplier_payments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_invoice_fk" FOREIGN KEY ("tenant_id","invoice_id") REFERENCES "public"."supplier_invoices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment_credits" ADD CONSTRAINT "supplier_payment_credits_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment_credits" ADD CONSTRAINT "supplier_payment_credits_payment_fk" FOREIGN KEY ("tenant_id","payment_id") REFERENCES "public"."supplier_payments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment_credits" ADD CONSTRAINT "supplier_payment_credits_return_fk" FOREIGN KEY ("tenant_id","return_id") REFERENCES "public"."purchase_returns"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_account_fk" FOREIGN KEY ("tenant_id","paid_from_account_id") REFERENCES "public"."gl_accounts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "expenses_date_idx" ON "expenses" USING btree ("tenant_id","expense_date","id");--> statement-breakpoint
CREATE UNIQUE INDEX "gl_accounts_system_key" ON "gl_accounts" USING btree ("tenant_id","system_key") WHERE "gl_accounts"."system_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "journal_entries_source_key" ON "journal_entries" USING btree ("tenant_id","source_type","source_id","source_event") WHERE "journal_entries"."source_type" <> 'manual';--> statement-breakpoint
CREATE UNIQUE INDEX "journal_entries_reverses_key" ON "journal_entries" USING btree ("reverses_entry_id") WHERE "journal_entries"."reverses_entry_id" is not null;--> statement-breakpoint
CREATE INDEX "journal_entries_date_idx" ON "journal_entries" USING btree ("tenant_id","entry_date","id");--> statement-breakpoint
CREATE INDEX "journal_entries_source_idx" ON "journal_entries" USING btree ("tenant_id","source_id");--> statement-breakpoint
CREATE INDEX "journal_entry_lines_account_idx" ON "journal_entry_lines" USING btree ("tenant_id","account_id","entry_date");--> statement-breakpoint
CREATE INDEX "supplier_payment_allocations_invoice_idx" ON "supplier_payment_allocations" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "supplier_payment_credits_return_idx" ON "supplier_payment_credits" USING btree ("return_id");--> statement-breakpoint
CREATE INDEX "supplier_payments_supplier_idx" ON "supplier_payments" USING btree ("tenant_id","supplier_id","id");--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_invoice_fk" FOREIGN KEY ("tenant_id","supplier_invoice_id") REFERENCES "public"."supplier_invoices"("tenant_id","id") ON DELETE no action ON UPDATE no action;