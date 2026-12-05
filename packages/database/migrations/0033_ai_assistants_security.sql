-- Milestone 9a (ADR-034): the care and health assistants. A thread is private to the person who
-- started it, even from managers with ai.usage.read (the request log already shows cost). Messages
-- are insert-only and go only with their thread: the owner deletes a thread through
-- app_ai_conversation_delete(), and the worker deletes threads 180 days after their last message
-- through app_ai_conversations_purge(). Both expire the thread's photos so the worker removes them.
-- A photo is linked once, to an identification or to an assistant message.
CREATE FUNCTION app_ai_conversation_expiry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.expires_at := NEW.last_message_at + interval '180 days';
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER ai_conversations_expiry BEFORE INSERT OR UPDATE ON ai_conversations FOR EACH ROW EXECUTE FUNCTION app_ai_conversation_expiry()
--> statement-breakpoint
CREATE TRIGGER ai_messages_no_update BEFORE UPDATE ON ai_messages FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_guard_ai_photo() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.identification_id IS DISTINCT FROM OLD.identification_id
     OR NEW.message_id IS DISTINCT FROM OLD.message_id THEN
    IF OLD.identification_id IS NOT NULL OR OLD.message_id IS NOT NULL
       OR (NEW.identification_id IS NULL AND NEW.message_id IS NULL)
       OR OLD.deleted_at IS NOT NULL OR OLD.expires_at <= now() THEN
      RAISE EXCEPTION 'photo_unavailable' USING ERRCODE = 'AB000';
    END IF;
    NEW.expires_at := OLD.created_at + interval '90 days';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_guard_ai_proposal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_allowed boolean := false;
BEGIN
  IF OLD.status <> 'pending' THEN RAISE EXCEPTION 'proposal_not_pending' USING ERRCODE = 'AB000'; END IF;
  IF NEW.status = 'pending' THEN RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000'; END IF;
  IF NEW.status = 'confirmed' THEN
    IF OLD.kind = 'purchase_order.draft' THEN v_allowed := app_can('procurement.manage', 'procurement'); END IF;
    IF OLD.kind = 'health_observation.record' THEN v_allowed := app_can('health.record', 'health'); END IF;
    IF NOT v_allowed THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
    END IF;
  END IF;
  IF NEW.status IN ('confirmed', 'rejected') AND NEW.decided_by IS DISTINCT FROM app_user_id() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  IF NEW.status = 'expired' AND (NEW.decided_by IS NOT NULL OR OLD.expires_at > now()) THEN
    RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
-- The caller's own thread in the current tenant; true when it was deleted.
CREATE FUNCTION app_ai_conversation_delete(p_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_found boolean;
BEGIN
  SELECT true INTO v_found FROM ai_conversations
  WHERE id = p_id AND tenant_id = app_tenant_id() AND user_id = app_user_id() AND app_is_member()
  FOR UPDATE;
  IF v_found IS NULL THEN RETURN false; END IF;
  UPDATE ai_photos SET expires_at = now()
  WHERE deleted_at IS NULL AND tenant_id = app_tenant_id()
    AND message_id IN (SELECT m.id FROM ai_messages m WHERE m.conversation_id = p_id);
  DELETE FROM ai_conversations WHERE id = p_id;
  RETURN true;
END $$
--> statement-breakpoint
-- Deletes up to p_limit threads whose last message is older than the retention period.
CREATE FUNCTION app_ai_conversations_purge(p_limit int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_ids uuid[];
BEGIN
  SELECT coalesce(array_agg(id), '{}') INTO v_ids FROM (
    SELECT c.id FROM ai_conversations c
    WHERE c.expires_at <= now()
    ORDER BY c.expires_at
    LIMIT least(greatest(p_limit, 1), 500)
    FOR UPDATE SKIP LOCKED) due;
  UPDATE ai_photos SET expires_at = now()
  WHERE deleted_at IS NULL
    AND message_id IN (SELECT m.id FROM ai_messages m WHERE m.conversation_id = ANY (v_ids));
  DELETE FROM ai_conversations WHERE id = ANY (v_ids);
  RETURN cardinality(v_ids);
END $$
--> statement-breakpoint
GRANT SELECT, INSERT ON ai_conversations, ai_messages TO abos_app
--> statement-breakpoint
GRANT UPDATE (message_count, last_message_at) ON ai_conversations TO abos_app
--> statement-breakpoint
GRANT UPDATE (message_id) ON ai_photos TO abos_app
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_ai_conversation_delete(uuid), app_ai_conversations_purge(int) TO abos_app
--> statement-breakpoint
ALTER TABLE ai_conversations ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY ai_conversations_select ON ai_conversations FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member() AND user_id = app_user_id())
--> statement-breakpoint
CREATE POLICY ai_conversations_insert ON ai_conversations FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_is_member() AND user_id = app_user_id() AND app_can('ai.assist', 'ai.assistants'))
--> statement-breakpoint
CREATE POLICY ai_conversations_update ON ai_conversations FOR UPDATE USING (tenant_id = app_tenant_id() AND app_is_member() AND user_id = app_user_id()) WITH CHECK (tenant_id = app_tenant_id() AND app_is_member() AND user_id = app_user_id())
--> statement-breakpoint
ALTER TABLE ai_messages ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY ai_messages_select ON ai_messages FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member() AND EXISTS (SELECT 1 FROM ai_conversations c WHERE c.tenant_id = ai_messages.tenant_id AND c.id = ai_messages.conversation_id AND c.user_id = app_user_id()))
--> statement-breakpoint
CREATE POLICY ai_messages_insert ON ai_messages FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_is_member() AND app_can('ai.assist', 'ai.assistants') AND EXISTS (SELECT 1 FROM ai_conversations c WHERE c.tenant_id = ai_messages.tenant_id AND c.id = ai_messages.conversation_id AND c.user_id = app_user_id()))
--> statement-breakpoint
DROP POLICY ai_photos_insert ON ai_photos
--> statement-breakpoint
CREATE POLICY ai_photos_insert ON ai_photos FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_is_member() AND uploaded_by = app_user_id() AND identification_id IS NULL AND message_id IS NULL AND deleted_at IS NULL AND (app_can('ai.identify', 'ai.identification') OR app_can('ai.assist', 'ai.assistants')))
--> statement-breakpoint
ALTER TABLE ai_proposals DROP CONSTRAINT ai_proposals_kind_check
--> statement-breakpoint
ALTER TABLE ai_proposals ADD CONSTRAINT ai_proposals_kind_check CHECK (kind in ('purchase_order.draft','health_observation.record'))
