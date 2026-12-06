CREATE TABLE "automation_rules" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"tank_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"enabled" boolean NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_rules_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "automation_rules_tank_kind_key" UNIQUE("tank_id","kind"),
	CONSTRAINT "automation_rules_kind_check" CHECK ("automation_rules"."kind" in ('leak_pumps_off'))
);
--> statement-breakpoint
CREATE TABLE "device_commands" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"output_id" uuid,
	"kind" text NOT NULL,
	"params" jsonb NOT NULL,
	"source" text NOT NULL,
	"rule_id" uuid,
	"alert_id" uuid,
	"requested_by" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	"result" jsonb,
	"expires_at" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_commands_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "device_commands_kind_check" CHECK ("device_commands"."kind" in ('light.set','feeder.dispense','pump.set','config.apply')),
	CONSTRAINT "device_commands_shape_check" CHECK (("device_commands"."kind" = 'config.apply') = ("device_commands"."output_id" is null)),
	CONSTRAINT "device_commands_source_check" CHECK ("device_commands"."source" in ('person','automation')),
	CONSTRAINT "device_commands_status_check" CHECK ("device_commands"."status" in ('pending','sent','acknowledged','rejected','failed','expired')),
	CONSTRAINT "device_commands_who_check" CHECK (("device_commands"."source" = 'automation') = ("device_commands"."rule_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "device_configs" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"timezone" text NOT NULL,
	"schedules" jsonb NOT NULL,
	"command_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_configs_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "device_configs_version_key" UNIQUE("device_id","version"),
	CONSTRAINT "device_configs_version_check" CHECK ("device_configs"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "device_firmware" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"version" text NOT NULL,
	"reported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_firmware_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "device_outputs" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"max_brightness" integer,
	"max_portions" integer,
	"daily_portions" integer,
	"min_switch_seconds" integer,
	"state_on" boolean,
	"state_brightness" integer,
	"override" boolean DEFAULT false NOT NULL,
	"state_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_outputs_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "device_outputs_kind_check" CHECK ("device_outputs"."kind" in ('light','feeder','pump')),
	CONSTRAINT "device_outputs_status_check" CHECK ("device_outputs"."status" in ('active','removed')),
	CONSTRAINT "device_outputs_key_check" CHECK ("device_outputs"."key" ~ '^[a-z0-9_-]{1,32}$'),
	CONSTRAINT "device_outputs_limits_check" CHECK (case "device_outputs"."kind"
        when 'light' then "device_outputs"."max_brightness" between 1 and 100
          and "device_outputs"."max_portions" is null and "device_outputs"."daily_portions" is null and "device_outputs"."min_switch_seconds" is null
        when 'feeder' then "device_outputs"."max_portions" between 1 and 10 and "device_outputs"."daily_portions" between 1 and 20
          and "device_outputs"."max_portions" <= "device_outputs"."daily_portions" and "device_outputs"."max_brightness" is null and "device_outputs"."min_switch_seconds" is null
        else "device_outputs"."min_switch_seconds" between 30 and 3600
          and "device_outputs"."max_brightness" is null and "device_outputs"."max_portions" is null and "device_outputs"."daily_portions" is null end),
	CONSTRAINT "device_outputs_state_check" CHECK ("device_outputs"."state_brightness" is null or "device_outputs"."state_brightness" between 0 and 100)
);
--> statement-breakpoint
CREATE TABLE "firmware_approvals" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"manufacturer" text NOT NULL,
	"model" text NOT NULL,
	"version" text NOT NULL,
	"note" text,
	"approved_by" uuid,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "firmware_approvals_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "config_applied_version" integer;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "config_applied_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "automation_rules" ADD CONSTRAINT "automation_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_rules" ADD CONSTRAINT "automation_rules_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_rules" ADD CONSTRAINT "automation_rules_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_commands" ADD CONSTRAINT "device_commands_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_commands" ADD CONSTRAINT "device_commands_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_commands" ADD CONSTRAINT "device_commands_device_fk" FOREIGN KEY ("tenant_id","device_id") REFERENCES "public"."devices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_commands" ADD CONSTRAINT "device_commands_output_fk" FOREIGN KEY ("tenant_id","output_id") REFERENCES "public"."device_outputs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_commands" ADD CONSTRAINT "device_commands_alert_fk" FOREIGN KEY ("tenant_id","alert_id") REFERENCES "public"."device_alerts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_configs" ADD CONSTRAINT "device_configs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_configs" ADD CONSTRAINT "device_configs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_configs" ADD CONSTRAINT "device_configs_device_fk" FOREIGN KEY ("tenant_id","device_id") REFERENCES "public"."devices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_firmware" ADD CONSTRAINT "device_firmware_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_firmware" ADD CONSTRAINT "device_firmware_device_fk" FOREIGN KEY ("tenant_id","device_id") REFERENCES "public"."devices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_outputs" ADD CONSTRAINT "device_outputs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_outputs" ADD CONSTRAINT "device_outputs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_outputs" ADD CONSTRAINT "device_outputs_device_fk" FOREIGN KEY ("tenant_id","device_id") REFERENCES "public"."devices"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "firmware_approvals" ADD CONSTRAINT "firmware_approvals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "firmware_approvals" ADD CONSTRAINT "firmware_approvals_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "device_commands_device_idx" ON "device_commands" USING btree ("tenant_id","device_id","created_at");--> statement-breakpoint
CREATE INDEX "device_commands_output_idx" ON "device_commands" USING btree ("output_id","created_at");--> statement-breakpoint
CREATE INDEX "device_commands_open_idx" ON "device_commands" USING btree ("created_at") WHERE "device_commands"."status" in ('pending','sent');--> statement-breakpoint
CREATE INDEX "device_firmware_device_idx" ON "device_firmware" USING btree ("device_id","reported_at");--> statement-breakpoint
CREATE UNIQUE INDEX "device_outputs_key_key" ON "device_outputs" USING btree ("device_id","key") WHERE "device_outputs"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "firmware_approvals_model_key" ON "firmware_approvals" USING btree ("tenant_id",lower("manufacturer"),lower("model"));