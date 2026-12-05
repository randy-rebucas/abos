CREATE TABLE "ai_conversations" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid,
	"assistant" text NOT NULL,
	"title" text NOT NULL,
	"tank_id" uuid,
	"batch_id" uuid,
	"species_id" uuid,
	"message_count" integer DEFAULT 0 NOT NULL,
	"last_message_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_conversations_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "ai_conversations_assistant_check" CHECK ("ai_conversations"."assistant" in ('care','health')),
	CONSTRAINT "ai_conversations_count_check" CHECK ("ai_conversations"."message_count" between 0 and 40),
	CONSTRAINT "ai_conversations_species_check" CHECK ("ai_conversations"."assistant" = 'care' or "ai_conversations"."species_id" is null)
);
--> statement-breakpoint
CREATE TABLE "ai_messages" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"role" text NOT NULL,
	"text" text,
	"answer" jsonb,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ai_request_id" uuid,
	"prompt_version" text,
	"proposal_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_messages_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "ai_messages_role_check" CHECK ("ai_messages"."role" in ('user','assistant')),
	CONSTRAINT "ai_messages_shape_check" CHECK (("ai_messages"."role" = 'user' and "ai_messages"."text" is not null and "ai_messages"."answer" is null and "ai_messages"."ai_request_id" is null)
        or ("ai_messages"."role" = 'assistant' and "ai_messages"."text" is null and "ai_messages"."answer" is not null and "ai_messages"."ai_request_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "ai_photos" ADD COLUMN "message_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_conversations" ADD CONSTRAINT "ai_conversations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_conversations" ADD CONSTRAINT "ai_conversations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_conversations" ADD CONSTRAINT "ai_conversations_species_id_species_id_fk" FOREIGN KEY ("species_id") REFERENCES "public"."species"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_conversations" ADD CONSTRAINT "ai_conversations_tank_fk" FOREIGN KEY ("tenant_id","tank_id") REFERENCES "public"."tanks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_conversations" ADD CONSTRAINT "ai_conversations_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."livestock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_messages" ADD CONSTRAINT "ai_messages_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_messages" ADD CONSTRAINT "ai_messages_conversation_fk" FOREIGN KEY ("tenant_id","conversation_id") REFERENCES "public"."ai_conversations"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_messages" ADD CONSTRAINT "ai_messages_request_fk" FOREIGN KEY ("tenant_id","ai_request_id") REFERENCES "public"."ai_requests"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_messages" ADD CONSTRAINT "ai_messages_proposal_fk" FOREIGN KEY ("tenant_id","proposal_id") REFERENCES "public"."ai_proposals"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_conversations_user_idx" ON "ai_conversations" USING btree ("tenant_id","user_id","last_message_at");--> statement-breakpoint
CREATE INDEX "ai_conversations_due_idx" ON "ai_conversations" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "ai_messages_conversation_idx" ON "ai_messages" USING btree ("tenant_id","conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_photos_message_idx" ON "ai_photos" USING btree ("tenant_id","message_id");--> statement-breakpoint
ALTER TABLE "ai_photos" ADD CONSTRAINT "ai_photos_one_use_check" CHECK ("ai_photos"."identification_id" is null or "ai_photos"."message_id" is null);