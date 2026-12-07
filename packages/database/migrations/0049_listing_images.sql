CREATE TABLE "species_listing_images" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"listing_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "species_listing_images_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "species_listing_images_storage_key" UNIQUE("storage_key"),
	CONSTRAINT "species_listing_images_type_check" CHECK ("species_listing_images"."content_type" in ('image/jpeg', 'image/png', 'image/webp')),
	CONSTRAINT "species_listing_images_size_check" CHECK ("species_listing_images"."size_bytes" > 0),
	CONSTRAINT "species_listing_images_key_check" CHECK ("species_listing_images"."storage_key" like 'tenants/' || "species_listing_images"."tenant_id"::text || '/listings/%')
);
--> statement-breakpoint
ALTER TABLE "species_listing_images" ADD CONSTRAINT "species_listing_images_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "species_listing_images" ADD CONSTRAINT "species_listing_images_listing_fk" FOREIGN KEY ("tenant_id","listing_id") REFERENCES "public"."species_listings"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "species_listing_images_listing_idx" ON "species_listing_images" USING btree ("tenant_id","listing_id","sort_order");