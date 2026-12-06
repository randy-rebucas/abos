CREATE TABLE "wholesale_buyers" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"email" text NOT NULL,
	"user_id" uuid,
	"status" text DEFAULT 'invited' NOT NULL,
	"token_hash" text,
	"invited_by" uuid,
	"invited_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wholesale_buyers_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "wholesale_buyers_token_key" UNIQUE("token_hash"),
	CONSTRAINT "wholesale_buyers_status_check" CHECK ("wholesale_buyers"."status" in ('invited','active','declined','revoked','expired')),
	CONSTRAINT "wholesale_buyers_state_check" CHECK (("wholesale_buyers"."status" = 'invited') = ("wholesale_buyers"."token_hash" is not null and "wholesale_buyers"."expires_at" is not null)
        and ("wholesale_buyers"."status" = 'active') <= ("wholesale_buyers"."user_id" is not null and "wholesale_buyers"."accepted_at" is not null)
        and ("wholesale_buyers"."status" in ('declined','revoked','expired')) = ("wholesale_buyers"."ended_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "orders" DROP CONSTRAINT "orders_status_check";--> statement-breakpoint
ALTER TABLE "orders" DROP CONSTRAINT "orders_payment_mode_check";--> statement-breakpoint
ALTER TABLE "orders" DROP CONSTRAINT "orders_shape_check";--> statement-breakpoint
DROP INDEX "orders_hold_idx";--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "ordered_quantity" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "channel" text DEFAULT 'web' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "wholesale_buyer_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "confirmed_by" uuid;--> statement-breakpoint
ALTER TABLE "user_notifications" ADD COLUMN "pushed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "wholesale_buyers" ADD CONSTRAINT "wholesale_buyers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wholesale_buyers" ADD CONSTRAINT "wholesale_buyers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wholesale_buyers" ADD CONSTRAINT "wholesale_buyers_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wholesale_buyers" ADD CONSTRAINT "wholesale_buyers_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wholesale_buyers_customer_idx" ON "wholesale_buyers" USING btree ("tenant_id","customer_id");--> statement-breakpoint
CREATE INDEX "wholesale_buyers_user_idx" ON "wholesale_buyers" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "wholesale_buyers_open_email_key" ON "wholesale_buyers" USING btree ("tenant_id","customer_id",lower("email")) WHERE "wholesale_buyers"."status" in ('invited','active');--> statement-breakpoint
CREATE UNIQUE INDEX "wholesale_buyers_active_user_key" ON "wholesale_buyers" USING btree ("tenant_id","user_id") WHERE "wholesale_buyers"."status" = 'active';--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_notifications_push_idx" ON "user_notifications" USING btree ("created_at") WHERE "user_notifications"."pushed_at" is null and "user_notifications"."kind" <> 'reminder';--> statement-breakpoint
CREATE INDEX "orders_hold_idx" ON "orders" USING btree ("hold_until") WHERE "orders"."status" in ('submitted','awaiting_payment','placed','preparing','ready');--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_ordered_check" CHECK ("order_items"."ordered_quantity" is null or "order_items"."ordered_quantity" >= "order_items"."quantity");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_channel_check" CHECK ("orders"."channel" in ('web','app'));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_wholesale_check" CHECK (("orders"."wholesale_buyer_id" is null or "orders"."customer_id" is not null)
        and ("orders"."payment_mode" <> 'account' or "orders"."wholesale_buyer_id" is not null)
        and (("orders"."status" = 'submitted') <= ("orders"."wholesale_buyer_id" is not null))
        and (("orders"."confirmed_at" is null) = ("orders"."confirmed_by" is null)));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_status_check" CHECK ("orders"."status" in ('submitted','awaiting_payment','placed','preparing','ready','completed','dispatched','delivered','cancelled','expired'));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_payment_mode_check" CHECK ("orders"."payment_mode" in ('online','at_pickup','account'));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_shape_check" CHECK (("orders"."fulfilment" = 'pickup') = ("orders"."zone_id" is null and "orders"."address" is null)
        and ("orders"."payment_mode" in ('online','account') or "orders"."fulfilment" = 'pickup')
        and "orders"."total" = "orders"."items_total" + "orders"."fee" and "orders"."items_total" >= 0 and "orders"."fee" >= 0
        and ("orders"."status" in ('completed','dispatched','delivered')) = ("orders"."sale_id" is not null)
        and ("orders"."status" = 'cancelled') = ("orders"."cancelled_reason" is not null));