ALTER TABLE "ai_conversations" DROP CONSTRAINT "ai_conversations_assistant_check";--> statement-breakpoint
ALTER TABLE "ai_conversations" ADD COLUMN "branch_id" uuid;--> statement-breakpoint
ALTER TABLE "ai_conversations" ADD CONSTRAINT "ai_conversations_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_conversations" ADD CONSTRAINT "ai_conversations_context_check" CHECK (("ai_conversations"."assistant" = 'consultant' or "ai_conversations"."branch_id" is null)
        and ("ai_conversations"."assistant" in ('care','health') or ("ai_conversations"."tank_id" is null and "ai_conversations"."batch_id" is null)));--> statement-breakpoint
ALTER TABLE "ai_conversations" ADD CONSTRAINT "ai_conversations_assistant_check" CHECK ("ai_conversations"."assistant" in ('care','health','consultant','business'));