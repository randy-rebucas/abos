CREATE TABLE "ai_identifications" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid,
	"ai_request_id" uuid NOT NULL,
	"status" text NOT NULL,
	"top_scientific_name" text,
	"top_species_id" uuid,
	"top_confidence" numeric(4, 3),
	"candidate_count" integer NOT NULL,
	"photo_count" integer NOT NULL,
	"origin" text,
	"water_type" text,
	"tank_id" uuid,
	"notes" text,
	"prompt_version" text NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_identifications_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "ai_identifications_status_check" CHECK ("ai_identifications"."status" in ('likely','uncertain','not_identified')),
	CONSTRAINT "ai_identifications_water_check" CHECK ("ai_identifications"."water_type" is null or "ai_identifications"."water_type" in ('freshwater','brackish','marine')),
	CONSTRAINT "ai_identifications_counts_check" CHECK ("ai_identifications"."candidate_count" between 0 and 5 and "ai_identifications"."photo_count" between 1 and 4)
);
--> statement-breakpoint
CREATE TABLE "ai_photos" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"uploaded_by" uuid,
	"storage_key" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"sha256" text NOT NULL,
	"identification_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_photos_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "ai_photos_storage_key" UNIQUE("storage_key"),
	CONSTRAINT "ai_photos_type_check" CHECK ("ai_photos"."content_type" = 'image/jpeg'),
	CONSTRAINT "ai_photos_size_check" CHECK ("ai_photos"."size_bytes" > 0 and "ai_photos"."width" > 0 and "ai_photos"."height" > 0),
	CONSTRAINT "ai_photos_key_check" CHECK ("ai_photos"."storage_key" like 'tenants/' || "ai_photos"."tenant_id"::text || '/ai-photos/%')
);
--> statement-breakpoint
CREATE TABLE "livestock_photos" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"caption" text,
	"source" text NOT NULL,
	"identification_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "livestock_photos_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "livestock_photos_storage_key" UNIQUE("storage_key"),
	CONSTRAINT "livestock_photos_type_check" CHECK ("livestock_photos"."content_type" = 'image/jpeg'),
	CONSTRAINT "livestock_photos_source_check" CHECK ("livestock_photos"."source" in ('upload','identification')),
	CONSTRAINT "livestock_photos_source_link_check" CHECK (("livestock_photos"."source" = 'identification') = ("livestock_photos"."identification_id" is not null)),
	CONSTRAINT "livestock_photos_size_check" CHECK ("livestock_photos"."size_bytes" > 0 and "livestock_photos"."width" > 0 and "livestock_photos"."height" > 0),
	CONSTRAINT "livestock_photos_key_check" CHECK ("livestock_photos"."storage_key" like 'tenants/' || "livestock_photos"."tenant_id"::text || '/livestock/%')
);
--> statement-breakpoint
ALTER TABLE "ai_identifications" ADD CONSTRAINT "ai_identifications_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_identifications" ADD CONSTRAINT "ai_identifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_identifications" ADD CONSTRAINT "ai_identifications_top_species_id_species_id_fk" FOREIGN KEY ("top_species_id") REFERENCES "public"."species"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_identifications" ADD CONSTRAINT "ai_identifications_request_fk" FOREIGN KEY ("tenant_id","ai_request_id") REFERENCES "public"."ai_requests"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_identifications" ADD CONSTRAINT "ai_identifications_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_photos" ADD CONSTRAINT "ai_photos_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_photos" ADD CONSTRAINT "ai_photos_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_photos" ADD CONSTRAINT "ai_photos_identification_fk" FOREIGN KEY ("tenant_id","identification_id") REFERENCES "public"."ai_identifications"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_photos" ADD CONSTRAINT "livestock_photos_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_photos" ADD CONSTRAINT "livestock_photos_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_photos" ADD CONSTRAINT "livestock_photos_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."livestock_batches"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "livestock_photos" ADD CONSTRAINT "livestock_photos_identification_fk" FOREIGN KEY ("tenant_id","identification_id") REFERENCES "public"."ai_identifications"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_identifications_created_idx" ON "ai_identifications" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_identifications_user_idx" ON "ai_identifications" USING btree ("tenant_id","user_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_photos_identification_idx" ON "ai_photos" USING btree ("tenant_id","identification_id");--> statement-breakpoint
CREATE INDEX "ai_photos_due_idx" ON "ai_photos" USING btree ("expires_at") WHERE "ai_photos"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "livestock_photos_batch_idx" ON "livestock_photos" USING btree ("tenant_id","batch_id","created_at");