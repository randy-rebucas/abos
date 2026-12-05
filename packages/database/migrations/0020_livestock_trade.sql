CREATE TABLE "livestock_transfers" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"batch_id" uuid NOT NULL,
	"from_tank_id" uuid,
	"to_tank_id" uuid,
	"item_id" uuid,
	"quantity" integer NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "livestock_transfers_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "livestock_transfers_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "livestock_transfers_check" CHECK ("livestock_transfers"."quantity" > 0 and "livestock_transfers"."from_tank_id" is distinct from "livestock_transfers"."to_tank_id")
);
--> statement-breakpoint
CREATE TABLE "livestock_write_downs" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"batch_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"reason" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "livestock_write_downs_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "livestock_write_downs_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "livestock_write_downs_amount_check" CHECK ("livestock_write_downs"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "journal_entries" DROP CONSTRAINT "journal_entries_source_check";--> statement-breakpoint
ALTER TABLE "livestock_batches" DROP CONSTRAINT "livestock_batches_origin_check";--> statement-breakpoint
ALTER TABLE "livestock_movements" DROP CONSTRAINT "livestock_movements_type_check";--> statement-breakpoint
ALTER TABLE "livestock_movements" DROP CONSTRAINT "livestock_movements_source_check";--> statement-breakpoint
ALTER TABLE "livestock_movements" DROP CONSTRAINT "livestock_movements_sign_check";--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ALTER COLUMN "variant_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ALTER COLUMN "variant_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "sale_lines" ALTER COLUMN "variant_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD COLUMN "listing_id" uuid;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD COLUMN "dead_on_arrival" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD COLUMN "tank_id" uuid;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD COLUMN "batch_id" uuid;--> statement-breakpoint
ALTER TABLE "livestock_movements" ADD COLUMN "source_line_id" uuid;--> statement-breakpoint
ALTER TABLE "pos_exceptions" ADD COLUMN "listing_id" uuid;--> statement-breakpoint
ALTER TABLE "pos_exceptions" ADD COLUMN "batch_id" uuid;--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD COLUMN "listing_id" uuid;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "listing_id" uuid;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "batch_id" uuid;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "item_id" uuid;--> statement-breakpoint
ALTER TABLE "sale_return_lines" ADD COLUMN "requarantine_batch_id" uuid;--> statement-breakpoint
ALTER TABLE "livestock_transfers" ADD CONSTRAINT "livestock_transfers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_transfers" ADD CONSTRAINT "livestock_transfers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_transfers" ADD CONSTRAINT "livestock_transfers_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."livestock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_transfers" ADD CONSTRAINT "livestock_transfers_from_tank_fk" FOREIGN KEY ("tenant_id","from_tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_transfers" ADD CONSTRAINT "livestock_transfers_to_tank_fk" FOREIGN KEY ("tenant_id","to_tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_transfers" ADD CONSTRAINT "livestock_transfers_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."livestock_items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_write_downs" ADD CONSTRAINT "livestock_write_downs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_write_downs" ADD CONSTRAINT "livestock_write_downs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_write_downs" ADD CONSTRAINT "livestock_write_downs_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."livestock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "livestock_transfers_batch_idx" ON "livestock_transfers" USING btree ("tenant_id","batch_id","id");--> statement-breakpoint
CREATE INDEX "livestock_write_downs_batch_idx" ON "livestock_write_downs" USING btree ("tenant_id","batch_id","id");--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_listing_fk" FOREIGN KEY ("tenant_id","listing_id") REFERENCES "public"."species_listings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."livestock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_exceptions" ADD CONSTRAINT "pos_exceptions_listing_fk" FOREIGN KEY ("tenant_id","listing_id") REFERENCES "public"."species_listings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_exceptions" ADD CONSTRAINT "pos_exceptions_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."livestock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_listing_fk" FOREIGN KEY ("tenant_id","listing_id") REFERENCES "public"."species_listings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_listing_fk" FOREIGN KEY ("tenant_id","listing_id") REFERENCES "public"."species_listings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."livestock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."livestock_items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_return_lines" ADD CONSTRAINT "sale_return_lines_requarantine_fk" FOREIGN KEY ("tenant_id","requarantine_batch_id") REFERENCES "public"."livestock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_source_check" CHECK (num_nonnulls("goods_receipt_lines"."variant_id", "goods_receipt_lines"."listing_id") = 1 and "goods_receipt_lines"."dead_on_arrival" >= 0
        and ("goods_receipt_lines"."listing_id" is not null or ("goods_receipt_lines"."dead_on_arrival" = 0 and "goods_receipt_lines"."tank_id" is null and "goods_receipt_lines"."batch_id" is null))
        and ("goods_receipt_lines"."listing_id" is null or ("goods_receipt_lines"."received_quantity" = trunc("goods_receipt_lines"."received_quantity")
          and "goods_receipt_lines"."rejected_quantity" = trunc("goods_receipt_lines"."rejected_quantity") and "goods_receipt_lines"."lot_code" is null and "goods_receipt_lines"."returned_quantity" = 0)));--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_source_check" CHECK ("journal_entries"."source_type" in ('manual','sale','sale_return','cash_session','pos_exception','customer_payment',
        'customer_account_entry','loyalty_transaction','stock_adjustment','stock_count','stock_transfer','goods_receipt',
        'purchase_return','supplier_invoice','supplier_payment','expense','livestock_batch','livestock_mortality',
        'livestock_write_down')
        and (("journal_entries"."source_type" = 'manual') = ("journal_entries"."source_id" is null)));--> statement-breakpoint
ALTER TABLE "livestock_batches" ADD CONSTRAINT "livestock_batches_origin_check" CHECK ("livestock_batches"."origin" in ('opening','purchase','return','bred','other'));--> statement-breakpoint
ALTER TABLE "livestock_movements" ADD CONSTRAINT "livestock_movements_type_check" CHECK ("livestock_movements"."type" in ('opening','mortality','mortality_void','receipt','sale','sale_void','transfer_out',
        'transfer_in','write_down','return_in'));--> statement-breakpoint
ALTER TABLE "livestock_movements" ADD CONSTRAINT "livestock_movements_source_check" CHECK ("livestock_movements"."source_type" in ('livestock_batch','livestock_mortality','goods_receipt','sale','sale_return',
        'pos_exception','livestock_transfer','livestock_write_down'));--> statement-breakpoint
ALTER TABLE "livestock_movements" ADD CONSTRAINT "livestock_movements_sign_check" CHECK ((("livestock_movements"."type" = 'write_down' and "livestock_movements"."quantity" = 0 and "livestock_movements"."value" < 0)
          or ("livestock_movements"."type" <> 'write_down' and "livestock_movements"."quantity" <> 0 and ("livestock_movements"."value" = 0 or sign("livestock_movements"."value") = sign("livestock_movements"."quantity"))))
        and ("livestock_movements"."type" not in ('opening','mortality_void','receipt','sale_void','transfer_in','return_in') or "livestock_movements"."quantity" > 0)
        and ("livestock_movements"."type" not in ('mortality','sale','transfer_out') or "livestock_movements"."quantity" < 0)
        and "livestock_movements"."unit_cost" >= 0 and "livestock_movements"."on_hand_after" >= 0 and "livestock_movements"."value_after" >= 0);--> statement-breakpoint
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_source_check" CHECK (num_nonnulls("purchase_order_lines"."variant_id", "purchase_order_lines"."listing_id") = 1
        and ("purchase_order_lines"."listing_id" is null or "purchase_order_lines"."quantity" = trunc("purchase_order_lines"."quantity")));--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_source_check" CHECK (num_nonnulls("sale_lines"."variant_id", "sale_lines"."batch_id") = 1 and ("sale_lines"."batch_id" is null) = ("sale_lines"."listing_id" is null)
        and ("sale_lines"."item_id" is null or "sale_lines"."batch_id" is not null)
        and ("sale_lines"."batch_id" is null or "sale_lines"."quantity" = trunc("sale_lines"."quantity")));