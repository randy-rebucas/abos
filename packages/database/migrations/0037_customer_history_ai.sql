CREATE TABLE "customer_ai_conversations" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"shop_tenant_id" uuid,
	"link_id" uuid,
	"aquarium_id" uuid,
	"species_id" uuid,
	"title" text NOT NULL,
	"message_count" integer DEFAULT 0 NOT NULL,
	"last_message_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_ai_conversations_id_owner_key" UNIQUE("id","owner_user_id"),
	CONSTRAINT "customer_ai_conversations_count_check" CHECK ("customer_ai_conversations"."message_count" between 0 and 40)
);
--> statement-breakpoint
CREATE TABLE "customer_ai_messages" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"role" text NOT NULL,
	"text" text,
	"answer" jsonb,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ai_request_id" uuid,
	"prompt_version" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_ai_messages_role_check" CHECK ("customer_ai_messages"."role" in ('user','assistant')),
	CONSTRAINT "customer_ai_messages_shape_check" CHECK (("customer_ai_messages"."role" = 'user' and "customer_ai_messages"."text" is not null and "customer_ai_messages"."answer" is null)
        or ("customer_ai_messages"."role" = 'assistant' and "customer_ai_messages"."text" is null and "customer_ai_messages"."answer" is not null))
);
--> statement-breakpoint
CREATE TABLE "customer_ai_photos" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"sha256" text NOT NULL,
	"identification_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_ai_photos_storage_key" UNIQUE("storage_key"),
	CONSTRAINT "customer_ai_photos_size_check" CHECK ("customer_ai_photos"."size_bytes" > 0 and "customer_ai_photos"."width" > 0 and "customer_ai_photos"."height" > 0),
	CONSTRAINT "customer_ai_photos_key_check" CHECK ("customer_ai_photos"."storage_key" like 'users/' || "customer_ai_photos"."owner_user_id"::text || '/ai-photos/%')
);
--> statement-breakpoint
CREATE TABLE "customer_crm_links" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"link_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"proposed_by" uuid,
	"proposed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"ended_by" text,
	"member_code" text,
	CONSTRAINT "customer_crm_links_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "customer_crm_links_member_code_key" UNIQUE("member_code"),
	CONSTRAINT "customer_crm_links_status_check" CHECK ("customer_crm_links"."status" in ('proposed','linked','declined','withdrawn','ended')),
	CONSTRAINT "customer_crm_links_member_check" CHECK (("customer_crm_links"."status" = 'linked') = ("customer_crm_links"."member_code" is not null)),
	CONSTRAINT "customer_crm_links_ended_check" CHECK (("customer_crm_links"."status" = 'ended') = ("customer_crm_links"."ended_by" is not null and "customer_crm_links"."ended_by" in ('customer','shop')))
);
--> statement-breakpoint
CREATE TABLE "customer_identifications" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"shop_tenant_id" uuid,
	"ai_request_id" uuid,
	"aquarium_id" uuid,
	"status" text NOT NULL,
	"top_scientific_name" text,
	"top_confidence" numeric(4, 3),
	"photo_count" integer NOT NULL,
	"water_type" text,
	"notes" text,
	"model" text NOT NULL,
	"prompt_version" text NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_identifications_status_check" CHECK ("customer_identifications"."status" in ('likely','uncertain','not_identified')),
	CONSTRAINT "customer_identifications_water_check" CHECK ("customer_identifications"."water_type" is null or "customer_identifications"."water_type" in ('freshwater','brackish','marine')),
	CONSTRAINT "customer_identifications_photos_check" CHECK ("customer_identifications"."photo_count" between 1 and 4)
);
--> statement-breakpoint
ALTER TABLE "user_notifications" DROP CONSTRAINT "user_notifications_kind_check";--> statement-breakpoint
ALTER TABLE "ai_requests" ADD COLUMN "channel" text DEFAULT 'business' NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_app_settings" ADD COLUMN "ai_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_app_settings" ADD COLUMN "ai_monthly_cap_credits" integer DEFAULT 50 NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_ai_conversations" ADD CONSTRAINT "customer_ai_conversations_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ai_conversations" ADD CONSTRAINT "customer_ai_conversations_shop_tenant_id_tenants_id_fk" FOREIGN KEY ("shop_tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ai_conversations" ADD CONSTRAINT "customer_ai_conversations_aquarium_id_customer_aquariums_id_fk" FOREIGN KEY ("aquarium_id") REFERENCES "public"."customer_aquariums"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ai_conversations" ADD CONSTRAINT "customer_ai_conversations_species_id_species_id_fk" FOREIGN KEY ("species_id") REFERENCES "public"."species"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ai_messages" ADD CONSTRAINT "customer_ai_messages_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ai_messages" ADD CONSTRAINT "customer_ai_messages_conversation_fk" FOREIGN KEY ("conversation_id","owner_user_id") REFERENCES "public"."customer_ai_conversations"("id","owner_user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_ai_photos" ADD CONSTRAINT "customer_ai_photos_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_crm_links" ADD CONSTRAINT "customer_crm_links_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_crm_links" ADD CONSTRAINT "customer_crm_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_crm_links" ADD CONSTRAINT "customer_crm_links_proposed_by_users_id_fk" FOREIGN KEY ("proposed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_crm_links" ADD CONSTRAINT "customer_crm_links_link_fk" FOREIGN KEY ("tenant_id","link_id") REFERENCES "public"."customer_shop_links"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_crm_links" ADD CONSTRAINT "customer_crm_links_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."customers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_identifications" ADD CONSTRAINT "customer_identifications_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_identifications" ADD CONSTRAINT "customer_identifications_shop_tenant_id_tenants_id_fk" FOREIGN KEY ("shop_tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_identifications" ADD CONSTRAINT "customer_identifications_aquarium_id_customer_aquariums_id_fk" FOREIGN KEY ("aquarium_id") REFERENCES "public"."customer_aquariums"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "customer_ai_conversations_owner_idx" ON "customer_ai_conversations" USING btree ("owner_user_id","last_message_at");--> statement-breakpoint
CREATE INDEX "customer_ai_conversations_due_idx" ON "customer_ai_conversations" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "customer_ai_messages_conversation_idx" ON "customer_ai_messages" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "customer_ai_photos_owner_idx" ON "customer_ai_photos" USING btree ("owner_user_id","id");--> statement-breakpoint
CREATE INDEX "customer_ai_photos_identification_idx" ON "customer_ai_photos" USING btree ("identification_id");--> statement-breakpoint
CREATE INDEX "customer_ai_photos_due_idx" ON "customer_ai_photos" USING btree ("expires_at") WHERE "customer_ai_photos"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_crm_links_open_link_key" ON "customer_crm_links" USING btree ("tenant_id","link_id") WHERE "customer_crm_links"."status" in ('proposed','linked');--> statement-breakpoint
CREATE UNIQUE INDEX "customer_crm_links_open_customer_key" ON "customer_crm_links" USING btree ("tenant_id","customer_id") WHERE "customer_crm_links"."status" in ('proposed','linked');--> statement-breakpoint
CREATE INDEX "customer_crm_links_user_idx" ON "customer_crm_links" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "customer_identifications_owner_idx" ON "customer_identifications" USING btree ("owner_user_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_requests_customer_idx" ON "ai_requests" USING btree ("tenant_id","user_id","created_at") WHERE "ai_requests"."channel" = 'customer_app';--> statement-breakpoint
ALTER TABLE "ai_requests" ADD CONSTRAINT "ai_requests_channel_check" CHECK ("ai_requests"."channel" in ('business','customer_app'));--> statement-breakpoint
ALTER TABLE "customer_app_settings" ADD CONSTRAINT "customer_app_settings_ai_cap_check" CHECK ("customer_app_settings"."ai_monthly_cap_credits" between 1 and 10000);--> statement-breakpoint
ALTER TABLE "user_notifications" ADD CONSTRAINT "user_notifications_kind_check" CHECK ("user_notifications"."kind" in ('reminder','shop_link','crm_link','system'));