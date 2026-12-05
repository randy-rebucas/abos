ALTER TABLE "pos_exceptions" DROP CONSTRAINT "pos_exceptions_shortfall_check";--> statement-breakpoint
ALTER TABLE "pos_exceptions" ADD CONSTRAINT "pos_exceptions_batch_check" CHECK ("pos_exceptions"."batch_id" is null or "pos_exceptions"."listing_id" is not null);--> statement-breakpoint
ALTER TABLE "pos_exceptions" ADD CONSTRAINT "pos_exceptions_shortfall_check" CHECK ("pos_exceptions"."kind" <> 'stock_shortfall' or ("pos_exceptions"."sale_line_id" is not null
        and ("pos_exceptions"."variant_id" is null) <> ("pos_exceptions"."listing_id" is null)
        and "pos_exceptions"."warehouse_id" is not null and "pos_exceptions"."quantity" > 0));