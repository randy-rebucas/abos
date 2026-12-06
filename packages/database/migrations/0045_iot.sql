CREATE TABLE "device_alerts" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"tank_id" uuid,
	"device_id" uuid,
	"metric" text,
	"direction" text,
	"range_min" numeric(14, 4),
	"range_max" numeric(14, 4),
	"first_value" numeric(14, 4),
	"last_value" numeric(14, 4),
	"readings" integer DEFAULT 0 NOT NULL,
	"confirmation" text NOT NULL,
	"unverified_sensor" boolean DEFAULT false NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_reading_at" timestamp with time zone,
	"cleared_at" timestamp with time zone,
	"acknowledged_at" timestamp with time zone,
	"acknowledged_by" uuid,
	"resolved_at" timestamp with time zone,
	"resolved_by" uuid,
	"resolution_note" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_alerts_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "device_alerts_kind_check" CHECK ("device_alerts"."kind" in ('threshold','leak','no_data')),
	CONSTRAINT "device_alerts_status_check" CHECK ("device_alerts"."status" in ('open','acknowledged','resolved')),
	CONSTRAINT "device_alerts_confirmation_check" CHECK ("device_alerts"."confirmation" in ('consecutive','second_sensor','manual_test','freshness')),
	CONSTRAINT "device_alerts_metric_check" CHECK ("device_alerts"."metric" is null or "device_alerts"."metric" in ('temperature','ph','ammonia','nitrite','nitrate','gh','kh','salinity','dissolved_oxygen','phosphate','conductivity','water_level','flow','pump_power','leak')),
	CONSTRAINT "device_alerts_direction_check" CHECK ("device_alerts"."direction" is null or "device_alerts"."direction" in ('low','high')),
	CONSTRAINT "device_alerts_shape_check" CHECK (("device_alerts"."kind" = 'no_data') = ("device_alerts"."metric" is null) and ("device_alerts"."kind" <> 'no_data' or "device_alerts"."device_id" is not null)),
	CONSTRAINT "device_alerts_resolved_check" CHECK (("device_alerts"."status" = 'resolved') = ("device_alerts"."resolved_at" is not null)
        and ("device_alerts"."status" <> 'resolved' or "device_alerts"."resolution_note" is not null)
        and ("device_alerts"."status" = 'open' or "device_alerts"."acknowledged_at" is not null or "device_alerts"."status" = 'resolved'))
);
--> statement-breakpoint
CREATE TABLE "device_assignments" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"tank_id" uuid NOT NULL,
	"from_at" timestamp with time zone DEFAULT now() NOT NULL,
	"to_at" timestamp with time zone,
	"assigned_by" uuid,
	"ended_by" uuid,
	CONSTRAINT "device_assignments_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "device_assignments_check" CHECK ("device_assignments"."to_at" is null or "device_assignments"."to_at" >= "device_assignments"."from_at")
);
--> statement-breakpoint
CREATE TABLE "device_calibrations" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"metric" text NOT NULL,
	"reference_value" numeric(14, 4) NOT NULL,
	"measured_value" numeric(14, 4) NOT NULL,
	"offset_value" numeric(14, 4) NOT NULL,
	"calibrated_at" timestamp with time zone NOT NULL,
	"due_on" date,
	"note" text,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_calibrations_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "device_calibrations_metric_check" CHECK ("device_calibrations"."metric" in ('temperature','ph','ammonia','nitrite','nitrate','gh','kh','salinity','dissolved_oxygen','phosphate','conductivity','water_level','flow','pump_power','leak') and "device_calibrations"."metric" <> 'leak'),
	CONSTRAINT "device_calibrations_offset_check" CHECK ("device_calibrations"."offset_value" = "device_calibrations"."reference_value" - "device_calibrations"."measured_value")
);
--> statement-breakpoint
CREATE TABLE "device_credentials" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"secret_hash" text NOT NULL,
	"hint" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "device_credentials_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "device_credentials_secret_key" UNIQUE("secret_hash")
);
--> statement-breakpoint
CREATE TABLE "device_telemetry_daily" (
	"tenant_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"metric" text NOT NULL,
	"bucket" date NOT NULL,
	"tank_id" uuid,
	"count" integer NOT NULL,
	"sum" numeric(20, 4) NOT NULL,
	"min_value" numeric(14, 4) NOT NULL,
	"max_value" numeric(14, 4) NOT NULL,
	CONSTRAINT "device_telemetry_daily_device_id_metric_bucket_pk" PRIMARY KEY("device_id","metric","bucket")
);
--> statement-breakpoint
CREATE TABLE "device_telemetry_hourly" (
	"tenant_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"metric" text NOT NULL,
	"bucket" timestamp with time zone NOT NULL,
	"tank_id" uuid,
	"count" integer NOT NULL,
	"sum" numeric(20, 4) NOT NULL,
	"min_value" numeric(14, 4) NOT NULL,
	"max_value" numeric(14, 4) NOT NULL,
	CONSTRAINT "device_telemetry_hourly_device_id_metric_bucket_pk" PRIMARY KEY("device_id","metric","bucket")
);
--> statement-breakpoint
CREATE TABLE "devices" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"transport" text DEFAULT 'mqtt' NOT NULL,
	"manufacturer" text,
	"model" text,
	"serial_number" text,
	"notes" text,
	"status" text DEFAULT 'active' NOT NULL,
	"stale_after_minutes" integer DEFAULT 15 NOT NULL,
	"tank_id" uuid,
	"assigned_at" timestamp with time zone,
	"online" boolean,
	"firmware_version" text,
	"last_status" jsonb,
	"last_status_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"last_reading_at" timestamp with time zone,
	"last_fault_reason" text,
	"last_fault_metric" text,
	"last_fault_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "devices_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "devices_kind_check" CHECK ("devices"."kind" in ('sensor_node','wifi_sensor','gateway','controller')),
	CONSTRAINT "devices_transport_check" CHECK ("devices"."transport" in ('mqtt','http')),
	CONSTRAINT "devices_status_check" CHECK ("devices"."status" in ('active','disabled','retired')),
	CONSTRAINT "devices_stale_check" CHECK ("devices"."stale_after_minutes" between 2 and 1440),
	CONSTRAINT "devices_tank_check" CHECK (("devices"."tank_id" is null) = ("devices"."assigned_at" is null))
);
--> statement-breakpoint
CREATE TABLE "iot_settings" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"confirm_readings" integer DEFAULT 3 NOT NULL,
	"second_sensor_minutes" integer DEFAULT 15 NOT NULL,
	"manual_test_minutes" integer DEFAULT 120 NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "iot_settings_check" CHECK ("iot_settings"."confirm_readings" between 2 and 10 and "iot_settings"."second_sensor_minutes" between 1 and 120
        and "iot_settings"."manual_test_minutes" between 10 and 1440)
);
--> statement-breakpoint
CREATE TABLE "tank_sensor_limits" (
	"tenant_id" uuid NOT NULL,
	"tank_id" uuid NOT NULL,
	"metric" text NOT NULL,
	"min_value" numeric(14, 4),
	"max_value" numeric(14, 4),
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tank_sensor_limits_tenant_id_tank_id_metric_pk" PRIMARY KEY("tenant_id","tank_id","metric"),
	CONSTRAINT "tank_sensor_limits_metric_check" CHECK ("tank_sensor_limits"."metric" in ('water_level','flow','pump_power')),
	CONSTRAINT "tank_sensor_limits_check" CHECK (("tank_sensor_limits"."min_value" is not null or "tank_sensor_limits"."max_value" is not null)
        and ("tank_sensor_limits"."min_value" is null or "tank_sensor_limits"."max_value" is null or "tank_sensor_limits"."min_value" <= "tank_sensor_limits"."max_value"))
);
--> statement-breakpoint
ALTER TABLE "device_alerts" ADD CONSTRAINT "device_alerts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_alerts" ADD CONSTRAINT "device_alerts_acknowledged_by_users_id_fk" FOREIGN KEY ("acknowledged_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_alerts" ADD CONSTRAINT "device_alerts_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_alerts" ADD CONSTRAINT "device_alerts_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_alerts" ADD CONSTRAINT "device_alerts_device_fk" FOREIGN KEY ("tenant_id","device_id") REFERENCES "public"."devices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_assignments" ADD CONSTRAINT "device_assignments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_assignments" ADD CONSTRAINT "device_assignments_assigned_by_users_id_fk" FOREIGN KEY ("assigned_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_assignments" ADD CONSTRAINT "device_assignments_ended_by_users_id_fk" FOREIGN KEY ("ended_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_assignments" ADD CONSTRAINT "device_assignments_device_fk" FOREIGN KEY ("tenant_id","device_id") REFERENCES "public"."devices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_assignments" ADD CONSTRAINT "device_assignments_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_calibrations" ADD CONSTRAINT "device_calibrations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_calibrations" ADD CONSTRAINT "device_calibrations_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_calibrations" ADD CONSTRAINT "device_calibrations_device_fk" FOREIGN KEY ("tenant_id","device_id") REFERENCES "public"."devices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_credentials" ADD CONSTRAINT "device_credentials_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_credentials" ADD CONSTRAINT "device_credentials_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_credentials" ADD CONSTRAINT "device_credentials_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_credentials" ADD CONSTRAINT "device_credentials_device_fk" FOREIGN KEY ("tenant_id","device_id") REFERENCES "public"."devices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_telemetry_daily" ADD CONSTRAINT "device_telemetry_daily_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_telemetry_daily" ADD CONSTRAINT "device_telemetry_daily_device_fk" FOREIGN KEY ("tenant_id","device_id") REFERENCES "public"."devices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_telemetry_hourly" ADD CONSTRAINT "device_telemetry_hourly_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_telemetry_hourly" ADD CONSTRAINT "device_telemetry_hourly_device_fk" FOREIGN KEY ("tenant_id","device_id") REFERENCES "public"."devices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iot_settings" ADD CONSTRAINT "iot_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iot_settings" ADD CONSTRAINT "iot_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_sensor_limits" ADD CONSTRAINT "tank_sensor_limits_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_sensor_limits" ADD CONSTRAINT "tank_sensor_limits_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tank_sensor_limits" ADD CONSTRAINT "tank_sensor_limits_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "device_alerts_status_idx" ON "device_alerts" USING btree ("tenant_id","status","opened_at");--> statement-breakpoint
CREATE INDEX "device_alerts_tank_idx" ON "device_alerts" USING btree ("tenant_id","tank_id","opened_at");--> statement-breakpoint
CREATE UNIQUE INDEX "device_alerts_active_reading_key" ON "device_alerts" USING btree ("tank_id","metric") WHERE "device_alerts"."status" in ('open','acknowledged') and "device_alerts"."kind" in ('threshold','leak');--> statement-breakpoint
CREATE UNIQUE INDEX "device_alerts_active_no_data_key" ON "device_alerts" USING btree ("device_id") WHERE "device_alerts"."status" in ('open','acknowledged') and "device_alerts"."kind" = 'no_data';--> statement-breakpoint
CREATE UNIQUE INDEX "device_assignments_open_key" ON "device_assignments" USING btree ("device_id") WHERE "device_assignments"."to_at" is null;--> statement-breakpoint
CREATE INDEX "device_assignments_device_idx" ON "device_assignments" USING btree ("tenant_id","device_id","from_at");--> statement-breakpoint
CREATE INDEX "device_calibrations_device_idx" ON "device_calibrations" USING btree ("device_id","metric","calibrated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "device_credentials_active_key" ON "device_credentials" USING btree ("device_id") WHERE "device_credentials"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "device_telemetry_hourly_tenant_idx" ON "device_telemetry_hourly" USING btree ("tenant_id","bucket");--> statement-breakpoint
CREATE INDEX "devices_tank_idx" ON "devices" USING btree ("tenant_id","tank_id");