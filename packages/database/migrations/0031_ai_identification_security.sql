-- Milestone 8b (ADR-033): AI identification. Identifications are insert-only. An AI photo is linked
-- to one identification once, which sets its retention to 90 days from upload; nothing else about it
-- changes through the application role. The worker marks expired photos deleted through
-- app_ai_photos_claim() and then removes their files.
SELECT 1
--> statement-breakpoint
CREATE TRIGGER ai_identifications_append_only BEFORE UPDATE OR DELETE ON ai_identifications FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE FUNCTION app_guard_ai_photo() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.identification_id IS DISTINCT FROM OLD.identification_id THEN
    IF OLD.identification_id IS NOT NULL OR NEW.identification_id IS NULL
       OR OLD.deleted_at IS NOT NULL OR OLD.expires_at <= now() THEN
      RAISE EXCEPTION 'photo_unavailable' USING ERRCODE = 'AB000';
    END IF;
    NEW.expires_at := OLD.created_at + interval '90 days';
  END IF;
  RETURN NEW;
END $$
--> statement-breakpoint
CREATE TRIGGER ai_photos_guard BEFORE UPDATE ON ai_photos FOR EACH ROW EXECUTE FUNCTION app_guard_ai_photo()
--> statement-breakpoint
CREATE TRIGGER ai_photos_no_delete BEFORE DELETE ON ai_photos FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
-- Marks up to p_limit expired photos deleted and returns their storage keys, for the worker to
-- remove from object storage. Rows stay, so an identification still shows that it had photos.
CREATE FUNCTION app_ai_photos_claim(p_limit int) RETURNS TABLE (id uuid, storage_key text)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE ai_photos p SET deleted_at = now()
  WHERE p.id IN (
    SELECT d.id FROM ai_photos d
    WHERE d.deleted_at IS NULL AND d.expires_at <= now()
    ORDER BY d.expires_at
    LIMIT least(greatest(p_limit, 1), 500)
    FOR UPDATE SKIP LOCKED)
  RETURNING p.id, p.storage_key
$$
--> statement-breakpoint
GRANT SELECT, INSERT ON ai_identifications TO abos_app
--> statement-breakpoint
GRANT SELECT, INSERT ON ai_photos TO abos_app
--> statement-breakpoint
GRANT UPDATE (identification_id) ON ai_photos TO abos_app
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON livestock_photos TO abos_app
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_ai_photos_claim(int) TO abos_app
--> statement-breakpoint
ALTER TABLE ai_identifications ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY ai_identifications_select ON ai_identifications FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member() AND (user_id = app_user_id() OR app_has_permission('ai.usage.read')))
--> statement-breakpoint
CREATE POLICY ai_identifications_insert ON ai_identifications FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_is_member() AND user_id = app_user_id() AND app_can('ai.identify', 'ai.identification'))
--> statement-breakpoint
ALTER TABLE ai_photos ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY ai_photos_select ON ai_photos FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member() AND (uploaded_by = app_user_id() OR app_has_permission('ai.usage.read')))
--> statement-breakpoint
CREATE POLICY ai_photos_insert ON ai_photos FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_is_member() AND uploaded_by = app_user_id() AND identification_id IS NULL AND deleted_at IS NULL AND app_can('ai.identify', 'ai.identification'))
--> statement-breakpoint
CREATE POLICY ai_photos_update ON ai_photos FOR UPDATE USING (tenant_id = app_tenant_id() AND app_is_member() AND uploaded_by = app_user_id()) WITH CHECK (tenant_id = app_tenant_id() AND app_is_member() AND uploaded_by = app_user_id())
--> statement-breakpoint
ALTER TABLE livestock_photos ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY livestock_photos_select ON livestock_photos FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY livestock_photos_insert ON livestock_photos FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND created_by = app_user_id() AND app_can('livestock.manage', 'livestock.basic'))
--> statement-breakpoint
CREATE POLICY livestock_photos_delete ON livestock_photos FOR DELETE USING (tenant_id = app_tenant_id() AND app_can('livestock.manage', 'livestock.basic'))
