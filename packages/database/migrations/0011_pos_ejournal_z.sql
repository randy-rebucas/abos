ALTER TABLE "e_journal_files" DROP CONSTRAINT "e_journal_files_day_key";--> statement-breakpoint
ALTER TABLE "e_journal_files" ADD COLUMN "z_reading_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "e_journal_files" ADD CONSTRAINT "e_journal_files_z_reading_fk" FOREIGN KEY ("tenant_id","z_reading_id") REFERENCES "public"."z_readings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "e_journal_files_day_idx" ON "e_journal_files" USING btree ("terminal_id","business_date");--> statement-breakpoint
ALTER TABLE "e_journal_files" ADD CONSTRAINT "e_journal_files_z_key" UNIQUE("z_reading_id","format");