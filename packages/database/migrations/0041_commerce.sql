CREATE TABLE "delivery_zones" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"name" text NOT NULL,
	"method" text NOT NULL,
	"postal_codes" text[] DEFAULT '{}'::text[] NOT NULL,
	"fee" bigint NOT NULL,
	"free_over" bigint,
	"min_order" bigint,
	"livestock_allowed" boolean DEFAULT false NOT NULL,
	"blocked_listing_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"eta_note" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_zones_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "delivery_zones_method_check" CHECK ("delivery_zones"."method" in ('delivery','courier')),
	CONSTRAINT "delivery_zones_status_check" CHECK ("delivery_zones"."status" in ('active','archived')),
	CONSTRAINT "delivery_zones_livestock_check" CHECK ("delivery_zones"."method" = 'delivery' or not "delivery_zones"."livestock_allowed"),
	CONSTRAINT "delivery_zones_amount_check" CHECK ("delivery_zones"."fee" >= 0 and coalesce("delivery_zones"."free_over", 0) >= 0 and coalesce("delivery_zones"."min_order", 0) >= 0)
);
--> statement-breakpoint
CREATE TABLE "order_events" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"status" text NOT NULL,
	"note" text,
	"actor_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_events_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "order_items" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"kind" text NOT NULL,
	"variant_id" uuid,
	"listing_id" uuid,
	"sku" text NOT NULL,
	"description" text NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"unit_price" bigint NOT NULL,
	"line_total" bigint NOT NULL,
	CONSTRAINT "order_items_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "order_items_line_key" UNIQUE("order_id","line_no"),
	CONSTRAINT "order_items_kind_check" CHECK ("order_items"."kind" in ('product','livestock','fee')),
	CONSTRAINT "order_items_source_check" CHECK (num_nonnulls("order_items"."variant_id", "order_items"."listing_id") = 1 and ("order_items"."kind" = 'livestock') = ("order_items"."listing_id" is not null)
        and ("order_items"."listing_id" is null or "order_items"."quantity" = trunc("order_items"."quantity"))),
	CONSTRAINT "order_items_amount_check" CHECK ("order_items"."quantity" > 0 and "order_items"."unit_price" >= 0 and "order_items"."line_total" = round("order_items"."quantity" * "order_items"."unit_price"))
);
--> statement-breakpoint
CREATE TABLE "order_payments" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"provider" text DEFAULT 'paymongo' NOT NULL,
	"checkout_id" text NOT NULL,
	"checkout_url" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"amount" bigint NOT NULL,
	"payment_id" text,
	"method" text,
	"provider_fee" bigint,
	"paid_at" timestamp with time zone,
	"refund_id" text,
	"refunded_at" timestamp with time zone,
	"refund_due" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_payments_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "order_payments_checkout_key" UNIQUE("provider","checkout_id"),
	CONSTRAINT "order_payments_provider_check" CHECK ("order_payments"."provider" in ('paymongo')),
	CONSTRAINT "order_payments_status_check" CHECK ("order_payments"."status" in ('pending','paid','expired','refunded')),
	CONSTRAINT "order_payments_state_check" CHECK ("order_payments"."amount" > 0 and ("order_payments"."status" in ('paid','refunded')) = ("order_payments"."payment_id" is not null and "order_payments"."paid_at" is not null)
        and ("order_payments"."status" = 'refunded') = ("order_payments"."refunded_at" is not null)
        and (not "order_payments"."refund_due" or "order_payments"."status" = 'paid'))
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"buyer_user_id" uuid NOT NULL,
	"customer_id" uuid,
	"client_uuid" uuid NOT NULL,
	"status" text NOT NULL,
	"fulfilment" text NOT NULL,
	"zone_id" uuid,
	"contact_name" text NOT NULL,
	"contact_phone" text NOT NULL,
	"contact_email" text NOT NULL,
	"address" jsonb,
	"note" text,
	"tracking_note" text,
	"payment_mode" text NOT NULL,
	"payment_status" text DEFAULT 'unpaid' NOT NULL,
	"currency" char(3) NOT NULL,
	"items_total" bigint NOT NULL,
	"fee" bigint NOT NULL,
	"total" bigint NOT NULL,
	"hold_until" timestamp with time zone,
	"sale_id" uuid,
	"cancelled_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "orders_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "orders_client_key" UNIQUE("buyer_user_id","client_uuid"),
	CONSTRAINT "orders_status_check" CHECK ("orders"."status" in ('awaiting_payment','placed','preparing','ready','completed','dispatched','delivered','cancelled','expired')),
	CONSTRAINT "orders_fulfilment_check" CHECK ("orders"."fulfilment" in ('pickup','delivery','courier')),
	CONSTRAINT "orders_payment_mode_check" CHECK ("orders"."payment_mode" in ('online','at_pickup')),
	CONSTRAINT "orders_payment_status_check" CHECK ("orders"."payment_status" in ('unpaid','paid','refunded')),
	CONSTRAINT "orders_shape_check" CHECK (("orders"."fulfilment" = 'pickup') = ("orders"."zone_id" is null and "orders"."address" is null)
        and ("orders"."payment_mode" = 'online' or "orders"."fulfilment" = 'pickup')
        and "orders"."total" = "orders"."items_total" + "orders"."fee" and "orders"."items_total" >= 0 and "orders"."fee" >= 0
        and ("orders"."status" in ('completed','dispatched','delivered')) = ("orders"."sale_id" is not null)
        and ("orders"."status" = 'cancelled') = ("orders"."cancelled_reason" is not null))
);
--> statement-breakpoint
CREATE TABLE "storefront_branches" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"pickup" boolean DEFAULT true NOT NULL,
	"delivery" boolean DEFAULT false NOT NULL,
	"pickup_note" text,
	"active" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "storefront_branches_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "storefront_branches_branch_key" UNIQUE("tenant_id","branch_id")
);
--> statement-breakpoint
CREATE TABLE "storefront_items" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"product_id" uuid,
	"listing_id" uuid,
	"published" boolean DEFAULT true NOT NULL,
	"featured" boolean DEFAULT false NOT NULL,
	"online_note" text,
	"livestock_mode" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "storefront_items_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "storefront_items_kind_check" CHECK (num_nonnulls("storefront_items"."product_id", "storefront_items"."listing_id") = 1
        and ("storefront_items"."listing_id" is null) = ("storefront_items"."livestock_mode" is null)
        and ("storefront_items"."livestock_mode" is null or "storefront_items"."livestock_mode" in ('pickup_only','pickup_and_delivery')))
);
--> statement-breakpoint
CREATE TABLE "storefront_settings" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"display_name" text NOT NULL,
	"tagline" text,
	"about" text,
	"contact_email" text,
	"contact_phone" text,
	"pay_at_pickup" boolean DEFAULT true NOT NULL,
	"checkout_hold_minutes" integer DEFAULT 30 NOT NULL,
	"pickup_hold_days" integer DEFAULT 3 NOT NULL,
	"fee_variant_id" uuid,
	"gateway_public_key" text,
	"gateway_secret_enc" text,
	"gateway_live" boolean DEFAULT false NOT NULL,
	"gateway_methods" text[] DEFAULT '{}'::text[] NOT NULL,
	"gateway_webhook_id" text,
	"gateway_webhook_secret_enc" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "storefront_settings_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "storefront_settings_tenant_key" UNIQUE("tenant_id"),
	CONSTRAINT "storefront_settings_hold_check" CHECK ("storefront_settings"."checkout_hold_minutes" between 10 and 120 and "storefront_settings"."pickup_hold_days" between 1 and 14),
	CONSTRAINT "storefront_settings_gateway_check" CHECK (("storefront_settings"."gateway_public_key" is null) = ("storefront_settings"."gateway_secret_enc" is null)
        and ("storefront_settings"."gateway_webhook_id" is null) = ("storefront_settings"."gateway_webhook_secret_enc" is null))
);
--> statement-breakpoint
ALTER TABLE "sale_payments" DROP CONSTRAINT "sale_payments_method_check";--> statement-breakpoint
ALTER TABLE "user_notifications" DROP CONSTRAINT "user_notifications_kind_check";--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "order_item_id" uuid;--> statement-breakpoint
ALTER TABLE "delivery_zones" ADD CONSTRAINT "delivery_zones_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_zones" ADD CONSTRAINT "delivery_zones_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_variant_fk" FOREIGN KEY ("tenant_id","variant_id") REFERENCES "public"."product_variants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_listing_fk" FOREIGN KEY ("tenant_id","listing_id") REFERENCES "public"."species_listings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_payments" ADD CONSTRAINT "order_payments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_payments" ADD CONSTRAINT "order_payments_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_buyer_user_id_users_id_fk" FOREIGN KEY ("buyer_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouses"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_zone_fk" FOREIGN KEY ("tenant_id","zone_id") REFERENCES "public"."delivery_zones"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_sale_fk" FOREIGN KEY ("tenant_id","sale_id") REFERENCES "public"."sales"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_branches" ADD CONSTRAINT "storefront_branches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_branches" ADD CONSTRAINT "storefront_branches_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_branches" ADD CONSTRAINT "storefront_branches_warehouse_fk" FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "public"."warehouses"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_items" ADD CONSTRAINT "storefront_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_items" ADD CONSTRAINT "storefront_items_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_items" ADD CONSTRAINT "storefront_items_listing_fk" FOREIGN KEY ("tenant_id","listing_id") REFERENCES "public"."species_listings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_settings" ADD CONSTRAINT "storefront_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storefront_settings" ADD CONSTRAINT "storefront_settings_fee_variant_fk" FOREIGN KEY ("tenant_id","fee_variant_id") REFERENCES "public"."product_variants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "delivery_zones_branch_idx" ON "delivery_zones" USING btree ("tenant_id","branch_id");--> statement-breakpoint
CREATE INDEX "order_events_order_idx" ON "order_events" USING btree ("tenant_id","order_id","created_at");--> statement-breakpoint
CREATE INDEX "order_items_variant_idx" ON "order_items" USING btree ("tenant_id","variant_id");--> statement-breakpoint
CREATE INDEX "order_items_listing_idx" ON "order_items" USING btree ("tenant_id","listing_id");--> statement-breakpoint
CREATE INDEX "order_payments_order_idx" ON "order_payments" USING btree ("tenant_id","order_id");--> statement-breakpoint
CREATE INDEX "orders_status_idx" ON "orders" USING btree ("tenant_id","status","branch_id");--> statement-breakpoint
CREATE INDEX "orders_buyer_idx" ON "orders" USING btree ("buyer_user_id","created_at");--> statement-breakpoint
CREATE INDEX "orders_hold_idx" ON "orders" USING btree ("hold_until") WHERE "orders"."status" in ('awaiting_payment','placed','preparing','ready');--> statement-breakpoint
CREATE UNIQUE INDEX "storefront_items_product_key" ON "storefront_items" USING btree ("tenant_id","product_id") WHERE "storefront_items"."product_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "storefront_items_listing_key" ON "storefront_items" USING btree ("tenant_id","listing_id") WHERE "storefront_items"."listing_id" is not null;--> statement-breakpoint
ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_method_check" CHECK ("sale_payments"."method" in ('cash','card','gcash','maya','qrph','bank_transfer','other','points','account','online'));--> statement-breakpoint
ALTER TABLE "user_notifications" ADD CONSTRAINT "user_notifications_kind_check" CHECK ("user_notifications"."kind" in ('reminder','shop_link','crm_link','service_quotation','service_report','order','system'));