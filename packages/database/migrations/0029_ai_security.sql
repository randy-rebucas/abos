-- Milestone 8a (ADR-010, ADR-032): AI foundation. The AI request log and feedback are insert-only;
-- a tenant's monthly AI credits are the cost of this month's requests; proposals change only from
-- pending, and confirming needs the permission of the action proposed. Knowledge documents are
-- global (tenant_id null) or a tenant's own; retrieval sees global plus the caller's tenant only.
SELECT 1
--> statement-breakpoint
-- The start of the current calendar month in a tenant's time zone.
CREATE FUNCTION app_ai_month_start(p_tenant uuid) RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT date_trunc('month', now() AT TIME ZONE t.timezone) AT TIME ZONE t.timezone
  FROM tenants t WHERE t.id = p_tenant
$$;
--> statement-breakpoint
-- What a tenant's AI requests cost this month, in micro-US-dollars. Every member may ask (the credit
-- check runs before any request); the request log itself is visible only with ai.usage.read.
CREATE FUNCTION app_ai_spent(p_tenant uuid) RETURNS bigint LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT (app_is_member_of(p_tenant) OR (p_tenant = app_tenant_id() AND app_support_active())
          OR app_platform_has('platform.ai.manage') OR app_platform_has('platform.tenants.read')) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  RETURN coalesce((SELECT sum(r.cost_micros) FROM ai_requests r
    WHERE r.tenant_id = p_tenant AND r.created_at >= app_ai_month_start(p_tenant)), 0);
END $$;
--> statement-breakpoint
-- Usage of a counted limit, now with ai_credits: this month's AI cost in credits (US$0.01), rounded up.
CREATE OR REPLACE FUNCTION app_usage(p_tenant uuid, p_key text) RETURNS bigint LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  CASE p_key
    WHEN 'branches' THEN
      RETURN (SELECT count(*) FROM branches WHERE tenant_id = p_tenant AND status = 'active');
    WHEN 'warehouses' THEN
      RETURN (SELECT count(*) FROM warehouses WHERE tenant_id = p_tenant AND status = 'active');
    WHEN 'members' THEN
      RETURN (SELECT count(*) FROM memberships WHERE tenant_id = p_tenant)
           + (SELECT count(*) FROM invitations WHERE tenant_id = p_tenant AND status = 'pending' AND expires_at > now());
    WHEN 'ai_credits' THEN
      RETURN (SELECT ceil(coalesce(sum(r.cost_micros), 0) / 10000.0)::bigint FROM ai_requests r
              WHERE r.tenant_id = p_tenant AND r.created_at >= app_ai_month_start(p_tenant));
    ELSE RETURN 0;
  END CASE;
END $$;
--> statement-breakpoint
-- The worker records the cost of its own model calls (embedding knowledge); it has no user, so it
-- cannot insert through RLS. Only these columns, and only statuses the log allows.
CREATE FUNCTION app_ai_record_usage(p jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  INSERT INTO ai_requests (tenant_id, feature, provider, model, status, input_tokens, output_tokens, images,
    cost_micros, latency_ms, error_code, subject_type, subject_id)
  VALUES (nullif(p->>'tenantId', '')::uuid, p->>'feature', p->>'provider', p->>'model', p->>'status',
    coalesce((p->>'inputTokens')::int, 0), coalesce((p->>'outputTokens')::int, 0), coalesce((p->>'images')::int, 0),
    coalesce((p->>'costMicros')::bigint, 0), coalesce((p->>'latencyMs')::int, 0), p->>'errorCode',
    p->>'subjectType', nullif(p->>'subjectId', '')::uuid)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;
--> statement-breakpoint
-- Chunks without an embedding for the current model, oldest first, for the worker. Archived
-- documents are skipped. Tenants whose AI is switched off, or out of credits, are skipped too.
CREATE FUNCTION app_ai_pending_chunks(p_model text, p_limit int)
RETURNS TABLE (id uuid, tenant_id uuid, document_id uuid, content text) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT c.id, c.tenant_id, c.document_id, c.content
  FROM knowledge_chunks c
  JOIN knowledge_documents d ON d.id = c.document_id AND d.status = 'active' AND d.version = c.document_version
  WHERE (c.embedding_model IS NULL OR c.embedding_model <> p_model)
    AND coalesce((SELECT f.enabled FROM ai_feature_settings f WHERE f.feature = 'knowledge_indexing'), true)
    AND (c.tenant_id IS NULL OR (
      coalesce((SELECT s.enabled FROM ai_settings s WHERE s.tenant_id = c.tenant_id), true)
      AND app_feature_enabled(c.tenant_id, 'ai.documents')
      AND (app_tenant_limit(c.tenant_id, 'ai_credits') IS NULL
           OR (SELECT coalesce(sum(r.cost_micros), 0) FROM ai_requests r
               WHERE r.tenant_id = c.tenant_id AND r.created_at >= app_ai_month_start(c.tenant_id))
              < app_tenant_limit(c.tenant_id, 'ai_credits') * 10000)))
  ORDER BY c.created_at, c.id
  LIMIT greatest(1, least(p_limit, 512))
$$;
--> statement-breakpoint
CREATE FUNCTION app_ai_store_embedding(p_chunk uuid, p_model text, p_embedding vector) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE knowledge_chunks SET embedding = p_embedding, embedding_model = p_model, embedded_at = now()
  WHERE id = p_chunk
$$;
--> statement-breakpoint
-- Counts for the control plane's AI page.
CREATE FUNCTION app_ai_index_stats()
RETURNS TABLE (global_documents bigint, tenant_documents bigint, chunks bigint, embedded bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT app_platform_has('platform.ai.manage') THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
  RETURN QUERY SELECT
    (SELECT count(*) FROM knowledge_documents WHERE tenant_id IS NULL AND status = 'active'),
    (SELECT count(*) FROM knowledge_documents WHERE tenant_id IS NOT NULL AND status = 'active'),
    (SELECT count(*) FROM knowledge_chunks),
    (SELECT count(*) FROM knowledge_chunks WHERE embedding IS NOT NULL);
END $$;
--> statement-breakpoint
-- Proposals: decided once, from pending. Confirming needs the permission and plan feature of the
-- proposed action (ADR-010); the API checks the same before running the owning module's service.
CREATE FUNCTION app_guard_ai_proposal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_allowed boolean := false;
BEGIN
  IF OLD.status <> 'pending' THEN RAISE EXCEPTION 'proposal_not_pending' USING ERRCODE = 'AB000'; END IF;
  IF NEW.status = 'pending' THEN RAISE EXCEPTION 'invalid_status' USING ERRCODE = 'AB000'; END IF;
  IF NEW.status = 'confirmed' THEN
    IF OLD.kind = 'purchase_order.draft' THEN v_allowed := app_can('procurement.manage', 'procurement'); END IF;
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
END $$;
--> statement-breakpoint
CREATE TRIGGER ai_proposals_guard BEFORE UPDATE ON ai_proposals FOR EACH ROW EXECUTE FUNCTION app_guard_ai_proposal()
--> statement-breakpoint
CREATE TRIGGER ai_requests_append_only BEFORE UPDATE OR DELETE ON ai_requests FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER ai_feedback_append_only BEFORE UPDATE OR DELETE ON ai_feedback FOR EACH ROW EXECUTE FUNCTION app_guard_append_only()
--> statement-breakpoint
CREATE TRIGGER ai_settings_touch BEFORE UPDATE ON ai_settings FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER ai_feature_settings_touch BEFORE UPDATE ON ai_feature_settings FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
CREATE TRIGGER knowledge_documents_touch BEFORE UPDATE ON knowledge_documents FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at()
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON ai_settings, ai_feature_settings, knowledge_documents TO abos_app
--> statement-breakpoint
GRANT SELECT, INSERT ON ai_requests, ai_feedback, ai_proposals TO abos_app
--> statement-breakpoint
GRANT UPDATE (status, decided_at, decided_by, decision_note, result_type, result_id) ON ai_proposals TO abos_app
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON knowledge_chunks TO abos_app
--> statement-breakpoint
GRANT SELECT ON ai_evaluations TO abos_app
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_ai_month_start(uuid), app_ai_spent(uuid), app_ai_record_usage(jsonb),
  app_ai_pending_chunks(text, int), app_ai_store_embedding(uuid, text, vector), app_ai_index_stats() TO abos_app
--> statement-breakpoint
ALTER TABLE ai_settings ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY ai_settings_select ON ai_settings FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
CREATE POLICY ai_settings_insert ON ai_settings FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('ai.settings.manage'))
--> statement-breakpoint
CREATE POLICY ai_settings_update ON ai_settings FOR UPDATE USING (tenant_id = app_tenant_id() AND app_has_permission('ai.settings.manage')) WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('ai.settings.manage'))
--> statement-breakpoint
ALTER TABLE ai_feature_settings ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY ai_feature_settings_select ON ai_feature_settings FOR SELECT USING (true)
--> statement-breakpoint
CREATE POLICY ai_feature_settings_insert ON ai_feature_settings FOR INSERT WITH CHECK (app_platform_has('platform.ai.manage'))
--> statement-breakpoint
CREATE POLICY ai_feature_settings_update ON ai_feature_settings FOR UPDATE USING (app_platform_has('platform.ai.manage')) WITH CHECK (app_platform_has('platform.ai.manage'))
--> statement-breakpoint
ALTER TABLE ai_requests ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY ai_requests_select ON ai_requests FOR SELECT USING ((tenant_id = app_tenant_id() AND app_is_member() AND (app_has_permission('ai.usage.read') OR user_id = app_user_id())) OR app_platform_has('platform.ai.manage'))
--> statement-breakpoint
CREATE POLICY ai_requests_insert ON ai_requests FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_is_member() AND user_id = app_user_id())
--> statement-breakpoint
ALTER TABLE ai_feedback ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY ai_feedback_select ON ai_feedback FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member() AND (app_has_permission('ai.usage.read') OR user_id = app_user_id()))
--> statement-breakpoint
CREATE POLICY ai_feedback_insert ON ai_feedback FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_is_member() AND user_id = app_user_id())
--> statement-breakpoint
ALTER TABLE ai_proposals ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY ai_proposals_select ON ai_proposals FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member() AND (app_has_permission('ai.proposals.read') OR created_by = app_user_id()))
--> statement-breakpoint
CREATE POLICY ai_proposals_insert ON ai_proposals FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_is_member() AND created_by = app_user_id() AND status = 'pending')
--> statement-breakpoint
CREATE POLICY ai_proposals_update ON ai_proposals FOR UPDATE USING (tenant_id = app_tenant_id() AND app_is_member() AND (app_has_permission('ai.proposals.read') OR created_by = app_user_id())) WITH CHECK (tenant_id = app_tenant_id() AND app_is_member())
--> statement-breakpoint
ALTER TABLE knowledge_documents ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY knowledge_documents_select ON knowledge_documents FOR SELECT USING (tenant_id IS NULL OR (tenant_id = app_tenant_id() AND app_is_member()))
--> statement-breakpoint
CREATE POLICY knowledge_documents_insert ON knowledge_documents FOR INSERT WITH CHECK ((tenant_id IS NOT NULL AND tenant_id = app_tenant_id() AND app_can('knowledge.documents.manage', 'ai.documents')) OR (tenant_id IS NULL AND (app_platform_has('platform.knowledge.publish') OR app_platform_has('platform.ai.manage'))))
--> statement-breakpoint
CREATE POLICY knowledge_documents_update ON knowledge_documents FOR UPDATE USING ((tenant_id IS NOT NULL AND tenant_id = app_tenant_id() AND app_can('knowledge.documents.manage', 'ai.documents')) OR (tenant_id IS NULL AND (app_platform_has('platform.knowledge.publish') OR app_platform_has('platform.ai.manage')))) WITH CHECK ((tenant_id IS NOT NULL AND tenant_id = app_tenant_id() AND app_can('knowledge.documents.manage', 'ai.documents')) OR (tenant_id IS NULL AND (app_platform_has('platform.knowledge.publish') OR app_platform_has('platform.ai.manage'))))
--> statement-breakpoint
ALTER TABLE knowledge_chunks ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY knowledge_chunks_select ON knowledge_chunks FOR SELECT USING (tenant_id IS NULL OR (tenant_id = app_tenant_id() AND app_is_member()))
--> statement-breakpoint
CREATE POLICY knowledge_chunks_insert ON knowledge_chunks FOR INSERT WITH CHECK ((tenant_id IS NOT NULL AND tenant_id = app_tenant_id() AND app_can('knowledge.documents.manage', 'ai.documents')) OR (tenant_id IS NULL AND (app_platform_has('platform.knowledge.publish') OR app_platform_has('platform.ai.manage'))))
--> statement-breakpoint
CREATE POLICY knowledge_chunks_delete ON knowledge_chunks FOR DELETE USING ((tenant_id IS NOT NULL AND tenant_id = app_tenant_id() AND app_can('knowledge.documents.manage', 'ai.documents')) OR (tenant_id IS NULL AND (app_platform_has('platform.knowledge.publish') OR app_platform_has('platform.ai.manage'))))
--> statement-breakpoint
ALTER TABLE ai_evaluations ENABLE ROW LEVEL SECURITY
--> statement-breakpoint
CREATE POLICY ai_evaluations_select ON ai_evaluations FOR SELECT USING (app_platform_has('platform.ai.manage'))
