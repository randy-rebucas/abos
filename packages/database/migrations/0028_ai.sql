CREATE TABLE "ai_evaluations" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"suite" text NOT NULL,
	"feature" text NOT NULL,
	"model" text,
	"cases" integer NOT NULL,
	"passed" integer NOT NULL,
	"score" numeric(6, 4) NOT NULL,
	"threshold" numeric(6, 4) NOT NULL,
	"ok" boolean NOT NULL,
	"git_ref" text,
	"notes" text,
	"details" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_evaluations_counts_check" CHECK ("ai_evaluations"."passed" between 0 and "ai_evaluations"."cases")
);
--> statement-breakpoint
CREATE TABLE "ai_feature_settings" (
	"feature" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"model" text,
	"effort" text,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_feature_settings_effort_check" CHECK ("ai_feature_settings"."effort" is null or "ai_feature_settings"."effort" in ('low','medium','high','xhigh','max'))
);
--> statement-breakpoint
CREATE TABLE "ai_feedback" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"user_id" uuid,
	"rating" text NOT NULL,
	"comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_feedback_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "ai_feedback_one_per_user" UNIQUE("request_id","user_id"),
	CONSTRAINT "ai_feedback_rating_check" CHECK ("ai_feedback"."rating" in ('helpful','not_helpful'))
);
--> statement-breakpoint
CREATE TABLE "ai_proposals" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"summary" text NOT NULL,
	"rationale" text,
	"payload" jsonb NOT NULL,
	"ai_request_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" uuid,
	"decision_note" text,
	"result_type" text,
	"result_id" uuid,
	CONSTRAINT "ai_proposals_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "ai_proposals_number_key" UNIQUE("tenant_id","number"),
	CONSTRAINT "ai_proposals_kind_check" CHECK ("ai_proposals"."kind" in ('purchase_order.draft')),
	CONSTRAINT "ai_proposals_status_check" CHECK ("ai_proposals"."status" in ('pending','confirmed','rejected','expired')),
	CONSTRAINT "ai_proposals_decision_check" CHECK (("ai_proposals"."status" = 'pending') = ("ai_proposals"."decided_at" is null)
        and ("ai_proposals"."status" <> 'confirmed' or "ai_proposals"."result_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "ai_requests" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid,
	"user_id" uuid,
	"feature" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"status" text NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cache_read_tokens" integer DEFAULT 0 NOT NULL,
	"cache_write_tokens" integer DEFAULT 0 NOT NULL,
	"images" integer DEFAULT 0 NOT NULL,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"latency_ms" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"prompt_version" text,
	"subject_type" text,
	"subject_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_requests_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "ai_requests_status_check" CHECK ("ai_requests"."status" in ('succeeded','failed','refused','invalid_output')),
	CONSTRAINT "ai_requests_counts_check" CHECK ("ai_requests"."input_tokens" >= 0 and "ai_requests"."output_tokens" >= 0 and "ai_requests"."cache_read_tokens" >= 0
        and "ai_requests"."cache_write_tokens" >= 0 and "ai_requests"."images" >= 0 and "ai_requests"."cost_micros" >= 0 and "ai_requests"."latency_ms" >= 0)
);
--> statement-breakpoint
CREATE TABLE "ai_settings" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge_chunks" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid,
	"document_id" uuid NOT NULL,
	"document_version" integer NOT NULL,
	"seq" integer NOT NULL,
	"content" text NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', content)) STORED NOT NULL,
	"embedding" vector(1024),
	"embedding_model" text,
	"embedded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_chunks_doc_seq_key" UNIQUE("document_id","seq"),
	CONSTRAINT "knowledge_chunks_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "knowledge_chunks_embedding_check" CHECK (("knowledge_chunks"."embedding" is null) = ("knowledge_chunks"."embedding_model" is null))
);
--> statement-breakpoint
CREATE TABLE "knowledge_documents" (
	"id" uuid PRIMARY KEY DEFAULT app_uuid_v7() NOT NULL,
	"tenant_id" uuid,
	"source_type" text NOT NULL,
	"source_id" uuid,
	"title" text NOT NULL,
	"kind" text DEFAULT 'other' NOT NULL,
	"body" text NOT NULL,
	"source_note" text,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_documents_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "knowledge_documents_source_check" CHECK ("knowledge_documents"."source_type" in ('species','tenant_document')
      and ("knowledge_documents"."source_type" = 'tenant_document') = ("knowledge_documents"."tenant_id" is not null)
      and ("knowledge_documents"."source_type" = 'species') = ("knowledge_documents"."source_id" is not null)),
	CONSTRAINT "knowledge_documents_kind_check" CHECK ("knowledge_documents"."kind" in ('care_sheet','policy','procedure','product_info','species','other')),
	CONSTRAINT "knowledge_documents_status_check" CHECK ("knowledge_documents"."status" in ('active','archived')),
	CONSTRAINT "knowledge_documents_version_check" CHECK ("knowledge_documents"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "ai_feature_settings" ADD CONSTRAINT "ai_feature_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_feedback" ADD CONSTRAINT "ai_feedback_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_feedback" ADD CONSTRAINT "ai_feedback_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_feedback" ADD CONSTRAINT "ai_feedback_request_fk" FOREIGN KEY ("tenant_id","request_id") REFERENCES "public"."ai_requests"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_proposals" ADD CONSTRAINT "ai_proposals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_proposals" ADD CONSTRAINT "ai_proposals_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_proposals" ADD CONSTRAINT "ai_proposals_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_proposals" ADD CONSTRAINT "ai_proposals_request_fk" FOREIGN KEY ("tenant_id","ai_request_id") REFERENCES "public"."ai_requests"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_requests" ADD CONSTRAINT "ai_requests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_requests" ADD CONSTRAINT "ai_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_chunks" ADD CONSTRAINT "knowledge_chunks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_chunks" ADD CONSTRAINT "knowledge_chunks_document_id_knowledge_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."knowledge_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD CONSTRAINT "knowledge_documents_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD CONSTRAINT "knowledge_documents_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD CONSTRAINT "knowledge_documents_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_evaluations_suite_idx" ON "ai_evaluations" USING btree ("suite","created_at");--> statement-breakpoint
CREATE INDEX "ai_proposals_status_idx" ON "ai_proposals" USING btree ("tenant_id","status","created_at");--> statement-breakpoint
CREATE INDEX "ai_requests_tenant_created_idx" ON "ai_requests" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "knowledge_chunks_tenant_idx" ON "knowledge_chunks" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "knowledge_chunks_search_idx" ON "knowledge_chunks" USING gin ("search");--> statement-breakpoint
CREATE INDEX "knowledge_chunks_embedding_idx" ON "knowledge_chunks" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "knowledge_chunks_pending_idx" ON "knowledge_chunks" USING btree ("created_at") WHERE "knowledge_chunks"."embedding" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_documents_source_key" ON "knowledge_documents" USING btree ("source_type","source_id") WHERE "knowledge_documents"."source_id" is not null;--> statement-breakpoint
CREATE INDEX "knowledge_documents_tenant_idx" ON "knowledge_documents" USING btree ("tenant_id","status");