CREATE TABLE "aquarium_share_grants" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"aquarium_id" uuid NOT NULL,
	"link_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "aquarium_share_grants_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "aquarium_share_grants_status_check" CHECK ("aquarium_share_grants"."status" in ('active','revoked')),
	CONSTRAINT "aquarium_share_grants_revoked_check" CHECK (("aquarium_share_grants"."status" = 'active') = ("aquarium_share_grants"."revoked_at" is null))
);
--> statement-breakpoint
CREATE TABLE "aquarium_share_reads" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"aquarium_id" uuid NOT NULL,
	"grant_id" uuid NOT NULL,
	"actor_user_id" uuid,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "aquarium_share_reads_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "customer_app_settings" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"link_code" text NOT NULL,
	"rotated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_app_settings_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "customer_app_settings_tenant_key" UNIQUE("tenant_id"),
	CONSTRAINT "customer_app_settings_link_code_key" UNIQUE("link_code")
);
--> statement-breakpoint
CREATE TABLE "customer_aquarium_equipment" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"aquarium_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"installed_on" date,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_aquarium_equipment_kind_check" CHECK ("customer_aquarium_equipment"."kind" in ('filter','heater','light','pump','air','co2','skimmer','chiller','substrate','decoration','other'))
);
--> statement-breakpoint
CREATE TABLE "customer_aquarium_inhabitants" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"aquarium_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"species_id" uuid,
	"name" text NOT NULL,
	"count" integer NOT NULL,
	"added_on" date,
	"removed_on" date,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_aquarium_inhabitants_kind_check" CHECK ("customer_aquarium_inhabitants"."kind" in ('fish','invertebrate','plant','coral')),
	CONSTRAINT "customer_aquarium_inhabitants_count_check" CHECK ("customer_aquarium_inhabitants"."count" between 1 and 10000)
);
--> statement-breakpoint
CREATE TABLE "customer_aquariums" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"water_type" text NOT NULL,
	"volume_liters" numeric(10, 2),
	"length_cm" numeric(7, 1),
	"width_cm" numeric(7, 1),
	"height_cm" numeric(7, 1),
	"set_up_on" date,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_aquariums_id_owner_key" UNIQUE("id","owner_user_id"),
	CONSTRAINT "customer_aquariums_water_type_check" CHECK ("customer_aquariums"."water_type" in ('freshwater','brackish','marine'))
);
--> statement-breakpoint
CREATE TABLE "customer_maintenance_logs" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"aquarium_id" uuid NOT NULL,
	"task" text NOT NULL,
	"done_at" timestamp with time zone NOT NULL,
	"notes" text,
	"reminder_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "customer_reminders" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"aquarium_id" uuid,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"task" text,
	"every_days" integer NOT NULL,
	"times" text[] NOT NULL,
	"starts_on" date NOT NULL,
	"time_zone" text NOT NULL,
	"notes" text,
	"active" boolean DEFAULT true NOT NULL,
	"next_due_at" timestamp with time zone,
	"last_fired_at" timestamp with time zone,
	"last_done_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_reminders_id_owner_key" UNIQUE("id","owner_user_id"),
	CONSTRAINT "customer_reminders_kind_check" CHECK ("customer_reminders"."kind" in ('feeding','maintenance','water_test','custom')),
	CONSTRAINT "customer_reminders_task_check" CHECK (("customer_reminders"."kind" = 'maintenance') = ("customer_reminders"."task" is not null) and ("customer_reminders"."kind" <> 'maintenance' or "customer_reminders"."aquarium_id" is not null)),
	CONSTRAINT "customer_reminders_every_days_check" CHECK ("customer_reminders"."every_days" between 1 and 365),
	CONSTRAINT "customer_reminders_times_check" CHECK (cardinality("customer_reminders"."times") between 1 and 6 and array_to_string("customer_reminders"."times", ',') ~ '^([01][0-9]|2[0-3]):[0-5][0-9](,([01][0-9]|2[0-3]):[0-5][0-9])*$'),
	CONSTRAINT "customer_reminders_due_check" CHECK ("customer_reminders"."active" or "customer_reminders"."next_due_at" is null)
);
--> statement-breakpoint
CREATE TABLE "customer_shop_links" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"ended_by" text,
	"ended_by_user_id" uuid,
	CONSTRAINT "customer_shop_links_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "customer_shop_links_status_check" CHECK ("customer_shop_links"."status" in ('active','ended')),
	CONSTRAINT "customer_shop_links_ended_check" CHECK (("customer_shop_links"."status" = 'active' and "customer_shop_links"."ended_at" is null and "customer_shop_links"."ended_by" is null)
        or ("customer_shop_links"."status" = 'ended' and "customer_shop_links"."ended_at" is not null and "customer_shop_links"."ended_by" in ('customer','shop')))
);
--> statement-breakpoint
CREATE TABLE "customer_water_readings" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"test_id" uuid NOT NULL,
	"aquarium_id" uuid NOT NULL,
	"parameter" text NOT NULL,
	"value" numeric(12, 3) NOT NULL,
	"measured_at" timestamp with time zone NOT NULL,
	CONSTRAINT "customer_water_readings_test_parameter_key" UNIQUE("test_id","parameter")
);
--> statement-breakpoint
CREATE TABLE "customer_water_tests" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"aquarium_id" uuid NOT NULL,
	"measured_at" timestamp with time zone NOT NULL,
	"method" text NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_water_tests_id_owner_key" UNIQUE("id","owner_user_id"),
	CONSTRAINT "customer_water_tests_method_check" CHECK ("customer_water_tests"."method" in ('test_strip','liquid_kit','meter','sensor','lab'))
);
--> statement-breakpoint
CREATE TABLE "push_devices" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"token" text NOT NULL,
	"platform" text NOT NULL,
	"device_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"disabled_at" timestamp with time zone,
	CONSTRAINT "push_devices_token_key" UNIQUE("token"),
	CONSTRAINT "push_devices_platform_check" CHECK ("push_devices"."platform" in ('ios','android'))
);
--> statement-breakpoint
CREATE TABLE "user_notifications" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	CONSTRAINT "user_notifications_kind_check" CHECK ("user_notifications"."kind" in ('reminder','shop_link','system'))
);
--> statement-breakpoint
ALTER TABLE "aquarium_share_grants" ADD CONSTRAINT "aquarium_share_grants_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aquarium_share_grants" ADD CONSTRAINT "aquarium_share_grants_aquarium_fk" FOREIGN KEY ("aquarium_id","user_id") REFERENCES "public"."customer_aquariums"("id","owner_user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aquarium_share_grants" ADD CONSTRAINT "aquarium_share_grants_link_fk" FOREIGN KEY ("tenant_id","link_id") REFERENCES "public"."customer_shop_links"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aquarium_share_reads" ADD CONSTRAINT "aquarium_share_reads_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aquarium_share_reads" ADD CONSTRAINT "aquarium_share_reads_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aquarium_share_reads" ADD CONSTRAINT "aquarium_share_reads_aquarium_fk" FOREIGN KEY ("aquarium_id","owner_user_id") REFERENCES "public"."customer_aquariums"("id","owner_user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aquarium_share_reads" ADD CONSTRAINT "aquarium_share_reads_grant_fk" FOREIGN KEY ("tenant_id","grant_id") REFERENCES "public"."aquarium_share_grants"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_app_settings" ADD CONSTRAINT "customer_app_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_aquarium_equipment" ADD CONSTRAINT "customer_aquarium_equipment_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_aquarium_equipment" ADD CONSTRAINT "customer_aquarium_equipment_aquarium_fk" FOREIGN KEY ("aquarium_id","owner_user_id") REFERENCES "public"."customer_aquariums"("id","owner_user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_aquarium_inhabitants" ADD CONSTRAINT "customer_aquarium_inhabitants_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_aquarium_inhabitants" ADD CONSTRAINT "customer_aquarium_inhabitants_species_id_species_id_fk" FOREIGN KEY ("species_id") REFERENCES "public"."species"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_aquarium_inhabitants" ADD CONSTRAINT "customer_aquarium_inhabitants_aquarium_fk" FOREIGN KEY ("aquarium_id","owner_user_id") REFERENCES "public"."customer_aquariums"("id","owner_user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_aquariums" ADD CONSTRAINT "customer_aquariums_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_maintenance_logs" ADD CONSTRAINT "customer_maintenance_logs_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_maintenance_logs" ADD CONSTRAINT "customer_maintenance_logs_reminder_id_customer_reminders_id_fk" FOREIGN KEY ("reminder_id") REFERENCES "public"."customer_reminders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_maintenance_logs" ADD CONSTRAINT "customer_maintenance_logs_aquarium_fk" FOREIGN KEY ("aquarium_id","owner_user_id") REFERENCES "public"."customer_aquariums"("id","owner_user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_reminders" ADD CONSTRAINT "customer_reminders_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_reminders" ADD CONSTRAINT "customer_reminders_aquarium_fk" FOREIGN KEY ("aquarium_id","owner_user_id") REFERENCES "public"."customer_aquariums"("id","owner_user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_shop_links" ADD CONSTRAINT "customer_shop_links_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_shop_links" ADD CONSTRAINT "customer_shop_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_shop_links" ADD CONSTRAINT "customer_shop_links_ended_by_user_id_users_id_fk" FOREIGN KEY ("ended_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_water_readings" ADD CONSTRAINT "customer_water_readings_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_water_readings" ADD CONSTRAINT "customer_water_readings_test_fk" FOREIGN KEY ("test_id","owner_user_id") REFERENCES "public"."customer_water_tests"("id","owner_user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_water_readings" ADD CONSTRAINT "customer_water_readings_aquarium_fk" FOREIGN KEY ("aquarium_id","owner_user_id") REFERENCES "public"."customer_aquariums"("id","owner_user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_water_tests" ADD CONSTRAINT "customer_water_tests_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_water_tests" ADD CONSTRAINT "customer_water_tests_aquarium_fk" FOREIGN KEY ("aquarium_id","owner_user_id") REFERENCES "public"."customer_aquariums"("id","owner_user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_devices" ADD CONSTRAINT "push_devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_notifications" ADD CONSTRAINT "user_notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "aquarium_share_grants_active_key" ON "aquarium_share_grants" USING btree ("link_id","aquarium_id") WHERE "aquarium_share_grants"."status" = 'active';--> statement-breakpoint
CREATE INDEX "aquarium_share_grants_aquarium_idx" ON "aquarium_share_grants" USING btree ("aquarium_id");--> statement-breakpoint
CREATE INDEX "aquarium_share_reads_owner_idx" ON "aquarium_share_reads" USING btree ("owner_user_id","id");--> statement-breakpoint
CREATE INDEX "customer_aquarium_equipment_aquarium_idx" ON "customer_aquarium_equipment" USING btree ("aquarium_id");--> statement-breakpoint
CREATE INDEX "customer_aquarium_inhabitants_aquarium_idx" ON "customer_aquarium_inhabitants" USING btree ("aquarium_id");--> statement-breakpoint
CREATE INDEX "customer_aquariums_owner_idx" ON "customer_aquariums" USING btree ("owner_user_id","id");--> statement-breakpoint
CREATE INDEX "customer_maintenance_logs_aquarium_idx" ON "customer_maintenance_logs" USING btree ("aquarium_id","done_at");--> statement-breakpoint
CREATE INDEX "customer_reminders_owner_idx" ON "customer_reminders" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "customer_reminders_due_idx" ON "customer_reminders" USING btree ("next_due_at");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_shop_links_active_key" ON "customer_shop_links" USING btree ("tenant_id","user_id") WHERE "customer_shop_links"."status" = 'active';--> statement-breakpoint
CREATE INDEX "customer_shop_links_user_idx" ON "customer_shop_links" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "customer_water_readings_aquarium_idx" ON "customer_water_readings" USING btree ("aquarium_id","parameter","measured_at");--> statement-breakpoint
CREATE INDEX "customer_water_tests_aquarium_idx" ON "customer_water_tests" USING btree ("aquarium_id","measured_at");--> statement-breakpoint
CREATE INDEX "push_devices_user_idx" ON "push_devices" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "user_notifications_user_idx" ON "user_notifications" USING btree ("user_id","id");--> statement-breakpoint
CREATE INDEX "user_notifications_created_idx" ON "user_notifications" USING btree ("created_at");