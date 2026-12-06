-- Milestone 10b (ADR-037): CRM links, purchase history and loyalty in the customer app, and customer
-- AI on a linked shop's credits.
--
-- CRM links change only through the app_crm_link_* functions: the shop proposes (customer_app.manage
-- and customers.read), the customer approves or declines, either side ends it. While linked, the
-- customer reads that record's sales and points through app_my_* functions that return chosen
-- columns only (never the shop's notes, credit or cost figures); the tables stay closed to them.
--
-- Customer AI rows (photos, identifications, threads) belong to the customer: owner-only RLS, no
-- tenant. The paying shop's request log gets one row per model call through app_customer_ai_record,
-- with channel 'customer_app'; app_customer_ai_access decides beforehand whether the shop's switch,
-- plan, credits and per-customer cap allow it.
SELECT 1
--> statement-breakpoint

-- CRM links -----------------------------------------------------------------------------------------
-- The shop proposes one of its customer records for an active link; the customer is told.
CREATE FUNCTION app_crm_link_propose(p_link uuid, p_customer uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_user uuid; v_id uuid; v_shop text; v_name text;
BEGIN
  IF app_tenant_id() IS NULL OR app_membership_id() IS NULL OR NOT app_is_member()
     OR NOT app_can('customer_app.manage', 'customer_aquariums') OR NOT app_has_permission('customers.read') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  SELECT l.user_id INTO v_user FROM customer_shop_links l
  WHERE l.id = p_link AND l.tenant_id = app_tenant_id() AND l.status = 'active' FOR UPDATE;
  IF v_user IS NULL THEN RAISE EXCEPTION 'link_not_active' USING ERRCODE = 'AB000'; END IF;
  SELECT c.name INTO v_name FROM customers c
  WHERE c.id = p_customer AND c.tenant_id = app_tenant_id() AND c.status = 'active';
  IF v_name IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000'; END IF;
  IF EXISTS (SELECT 1 FROM customer_crm_links k WHERE k.tenant_id = app_tenant_id()
             AND (k.link_id = p_link OR k.customer_id = p_customer) AND k.status IN ('proposed', 'linked')) THEN
    RAISE EXCEPTION 'crm_link_exists' USING ERRCODE = 'AB000';
  END IF;
  INSERT INTO customer_crm_links (tenant_id, link_id, user_id, customer_id, proposed_by)
  VALUES (app_tenant_id(), p_link, v_user, p_customer, app_user_id())
  RETURNING id INTO v_id;
  SELECT name INTO v_shop FROM tenants WHERE id = app_tenant_id();
  INSERT INTO user_notifications (user_id, kind, title, body, data)
  VALUES (v_user, 'crm_link', left(v_shop || ' asks to link your customer record', 120),
    left('Approve it to see your purchases and points at ' || v_shop || ' in the app. It does not share any aquarium.', 500),
    jsonb_build_object('linkId', p_link::text, 'crmLinkId', v_id::text));
  RETURN v_id;
END $$;
--> statement-breakpoint
-- The customer approves (with the member code the API made) or declines an open request.
CREATE FUNCTION app_crm_link_decide(p_id uuid, p_accept boolean, p_member_code text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_row customer_crm_links;
BEGIN
  IF app_user_id() IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'AB000'; END IF;
  SELECT * INTO v_row FROM customer_crm_links WHERE id = p_id AND user_id = app_user_id() FOR UPDATE;
  IF v_row.id IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000'; END IF;
  IF v_row.status <> 'proposed' OR NOT EXISTS (
       SELECT 1 FROM customer_shop_links l WHERE l.tenant_id = v_row.tenant_id AND l.id = v_row.link_id AND l.status = 'active') THEN
    RAISE EXCEPTION 'crm_link_not_open' USING ERRCODE = 'AB000';
  END IF;
  IF p_accept THEN
    UPDATE customer_crm_links SET status = 'linked', decided_at = now(), member_code = p_member_code WHERE id = p_id;
    RETURN 'linked';
  END IF;
  UPDATE customer_crm_links SET status = 'declined', decided_at = now() WHERE id = p_id;
  RETURN 'declined';
END $$;
--> statement-breakpoint
-- Ends a CRM link. The customer ends a linked one; the shop withdraws a request or ends a link, and
-- the customer is told. Returns the new status.
CREATE FUNCTION app_crm_link_end(p_id uuid, p_by text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_row customer_crm_links; v_status text; v_shop text;
BEGIN
  IF p_by = 'customer' THEN
    SELECT * INTO v_row FROM customer_crm_links WHERE id = p_id AND user_id = app_user_id() FOR UPDATE;
    IF v_row.id IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000'; END IF;
    IF v_row.status <> 'linked' THEN RAISE EXCEPTION 'crm_link_not_open' USING ERRCODE = 'AB000'; END IF;
    v_status := 'ended';
  ELSIF p_by = 'shop' THEN
    IF app_tenant_id() IS NULL OR app_membership_id() IS NULL OR NOT app_is_member()
       OR NOT app_has_permission('customer_app.manage') THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
    END IF;
    SELECT * INTO v_row FROM customer_crm_links WHERE id = p_id AND tenant_id = app_tenant_id() FOR UPDATE;
    IF v_row.id IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000'; END IF;
    IF v_row.status NOT IN ('proposed', 'linked') THEN RAISE EXCEPTION 'crm_link_not_open' USING ERRCODE = 'AB000'; END IF;
    v_status := CASE WHEN v_row.status = 'proposed' THEN 'withdrawn' ELSE 'ended' END;
  ELSE
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000';
  END IF;
  UPDATE customer_crm_links SET status = v_status, member_code = NULL,
    ended_at = CASE WHEN v_status = 'ended' THEN now() END,
    ended_by = CASE WHEN v_status = 'ended' THEN p_by END
  WHERE id = p_id;
  IF p_by = 'shop' AND v_status = 'ended' THEN
    SELECT name INTO v_shop FROM tenants WHERE id = v_row.tenant_id;
    INSERT INTO user_notifications (user_id, kind, title, body, data)
    VALUES (v_row.user_id, 'crm_link', left(v_shop || ' unlinked your customer record', 120),
      left('Your purchases and points at ' || v_shop || ' are no longer shown in the app.', 500),
      jsonb_build_object('linkId', v_row.link_id::text));
  END IF;
  RETURN v_status;
END $$;
--> statement-breakpoint
-- A new member code for the customer's own card (the old one stops working at the till).
CREATE FUNCTION app_crm_link_new_member_code(p_id uuid, p_code text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE customer_crm_links SET member_code = p_code
  WHERE id = p_id AND user_id = app_user_id() AND status = 'linked';
  IF NOT FOUND THEN RAISE EXCEPTION 'crm_link_not_open' USING ERRCODE = 'AB000'; END IF;
END $$;
--> statement-breakpoint
-- The record's code and name, for the customer it is proposed to or linked with (customers cannot
-- read the shop's customer table).
CREATE FUNCTION app_crm_record_label(p_id uuid) RETURNS TABLE (code text, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.code, c.name FROM customer_crm_links k
  JOIN customers c ON c.tenant_id = k.tenant_id AND c.id = k.customer_id
  WHERE k.id = p_id AND k.user_id = app_user_id() AND k.status IN ('proposed', 'linked')
$$;
--> statement-breakpoint
-- The till: the customer behind a scanned member code, in the current tenant.
CREATE FUNCTION app_customer_by_member_code(p_code text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT k.customer_id FROM customer_crm_links k
  JOIN customer_shop_links l ON l.tenant_id = k.tenant_id AND l.id = k.link_id AND l.status = 'active'
  WHERE app_tenant_id() IS NOT NULL AND app_is_member()
    AND (app_has_permission('pos.sell') OR app_has_permission('customers.read'))
    AND k.tenant_id = app_tenant_id() AND k.status = 'linked' AND k.member_code = p_code
$$;
--> statement-breakpoint
-- Ending a shop link also closes its CRM link (same as 0036 otherwise).
CREATE OR REPLACE FUNCTION app_guard_shop_link() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE v_shop text;
BEGIN
  IF OLD.status <> 'active' OR NEW.status <> 'ended'
     OR NEW.tenant_id <> OLD.tenant_id OR NEW.user_id <> OLD.user_id OR NEW.linked_at <> OLD.linked_at THEN
    RAISE EXCEPTION 'link_not_active' USING ERRCODE = 'AB000';
  END IF;
  NEW.ended_at := now();
  NEW.ended_by_user_id := app_user_id();
  IF NEW.ended_by = 'customer' AND OLD.user_id IS DISTINCT FROM app_user_id() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  IF NEW.ended_by = 'shop' AND NOT (OLD.tenant_id = app_tenant_id() AND app_has_permission('customer_app.manage')) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000';
  END IF;
  UPDATE aquarium_share_grants SET status = 'revoked', revoked_at = now()
  WHERE tenant_id = OLD.tenant_id AND link_id = OLD.id AND status = 'active';
  UPDATE customer_crm_links SET member_code = NULL,
    status = CASE WHEN status = 'linked' THEN 'ended' WHEN NEW.ended_by = 'shop' THEN 'withdrawn' ELSE 'declined' END,
    decided_at = CASE WHEN status = 'proposed' THEN now() ELSE decided_at END,
    ended_at = CASE WHEN status = 'linked' THEN now() END,
    ended_by = CASE WHEN status = 'linked' THEN NEW.ended_by END
  WHERE tenant_id = OLD.tenant_id AND link_id = OLD.id AND status IN ('proposed', 'linked');
  IF NEW.ended_by = 'shop' THEN
    SELECT name INTO v_shop FROM tenants WHERE id = OLD.tenant_id;
    INSERT INTO user_notifications (user_id, kind, title, body, data)
    VALUES (OLD.user_id, 'shop_link', v_shop || ' ended your link',
      v_shop || ' no longer sees the aquariums you shared with it. You can link again with its code.',
      jsonb_build_object('linkId', OLD.id::text));
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint

-- The customer's purchases and points -----------------------------------------------------------------
-- The shop and customer record behind one of the caller's active links, while the CRM link is linked.
CREATE FUNCTION app_my_crm_customer(p_link uuid) RETURNS TABLE (tenant_id uuid, customer_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT k.tenant_id, k.customer_id FROM customer_crm_links k
  JOIN customer_shop_links l ON l.tenant_id = k.tenant_id AND l.id = k.link_id
  WHERE app_user_id() IS NOT NULL AND l.id = p_link AND l.user_id = app_user_id() AND l.status = 'active'
    AND k.user_id = app_user_id() AND k.status = 'linked'
$$;
--> statement-breakpoint
-- Sales on the linked record, newest first (keyset on id; ids are time-ordered).
CREATE FUNCTION app_my_purchases(p_link uuid, p_before uuid, p_limit int) RETURNS SETOF jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid; v_customer uuid;
BEGIN
  SELECT m.tenant_id, m.customer_id INTO v_tenant, v_customer FROM app_my_crm_customer(p_link) m;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000'; END IF;
  RETURN QUERY
  SELECT jsonb_build_object(
    'id', s.id, 'invoiceNo', s.invoice_no, 'soldAt', s.sold_at, 'branchName', b.name, 'currency', s.currency,
    'total', s.total, 'status', s.status, 'pointsEarned', s.points_earned, 'pointsRedeemed', s.points_redeemed,
    'items', (SELECT count(*) FROM sale_lines sl WHERE sl.tenant_id = s.tenant_id AND sl.sale_id = s.id),
    'refunded', coalesce((SELECT sum(r.refund_total) FROM sale_returns r WHERE r.tenant_id = s.tenant_id AND r.sale_id = s.id), 0))
  FROM sales s JOIN branches b ON b.tenant_id = s.tenant_id AND b.id = s.branch_id
  WHERE s.tenant_id = v_tenant AND s.customer_id = v_customer AND (p_before IS NULL OR s.id < p_before)
  ORDER BY s.id DESC
  LIMIT least(greatest(p_limit, 1), 101);
END $$;
--> statement-breakpoint
-- One sale on the linked record, with its lines, payments and returns.
CREATE FUNCTION app_my_purchase(p_link uuid, p_sale uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid; v_customer uuid; v_out jsonb;
BEGIN
  SELECT m.tenant_id, m.customer_id INTO v_tenant, v_customer FROM app_my_crm_customer(p_link) m;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000'; END IF;
  SELECT jsonb_build_object(
    'id', s.id, 'invoiceNo', s.invoice_no, 'soldAt', s.sold_at, 'branchName', b.name, 'currency', s.currency,
    'total', s.total, 'status', s.status, 'pointsEarned', s.points_earned, 'pointsRedeemed', s.points_redeemed,
    'subtotal', s.subtotal, 'discountTotal', s.discount_total, 'vatAmount', s.vat_amount,
    'lines', coalesce((SELECT jsonb_agg(jsonb_build_object('lineNo', sl.line_no, 'description', sl.description, 'sku', sl.sku,
        'quantity', sl.quantity, 'unitPrice', sl.unit_price, 'discount', sl.discount + sl.vat_exemption, 'net', sl.net) ORDER BY sl.line_no)
      FROM sale_lines sl WHERE sl.tenant_id = s.tenant_id AND sl.sale_id = s.id), '[]'),
    'payments', coalesce((SELECT jsonb_agg(jsonb_build_object('method', p.method, 'amount', p.amount) ORDER BY p.id)
      FROM sale_payments p WHERE p.tenant_id = s.tenant_id AND p.sale_id = s.id), '[]'),
    'returns', coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'returnNo', r.return_no, 'at', r.created_at,
        'reason', r.reason, 'refundTotal', r.refund_total,
        'lines', coalesce((SELECT jsonb_agg(jsonb_build_object('description', sl.description, 'quantity', rl.quantity, 'amount', rl.amount) ORDER BY sl.line_no)
          FROM sale_return_lines rl JOIN sale_lines sl ON sl.tenant_id = rl.tenant_id AND sl.id = rl.sale_line_id
          WHERE rl.tenant_id = r.tenant_id AND rl.return_id = r.id), '[]')) ORDER BY r.id)
      FROM sale_returns r WHERE r.tenant_id = s.tenant_id AND r.sale_id = s.id), '[]'),
    'refunded', coalesce((SELECT sum(r.refund_total) FROM sale_returns r WHERE r.tenant_id = s.tenant_id AND r.sale_id = s.id), 0),
    'items', (SELECT count(*) FROM sale_lines sl WHERE sl.tenant_id = s.tenant_id AND sl.sale_id = s.id))
  INTO v_out
  FROM sales s JOIN branches b ON b.tenant_id = s.tenant_id AND b.id = s.branch_id
  WHERE s.tenant_id = v_tenant AND s.customer_id = v_customer AND s.id = p_sale;
  IF v_out IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000'; END IF;
  RETURN v_out;
END $$;
--> statement-breakpoint
-- Points on the linked record: balance, value, points expiring within 30 days, and a page of history.
CREATE FUNCTION app_my_loyalty(p_link uuid, p_before uuid, p_limit int) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid; v_customer uuid; v_points bigint; v_due bigint; v_soon bigint; v_out jsonb;
BEGIN
  SELECT m.tenant_id, m.customer_id INTO v_tenant, v_customer FROM app_my_crm_customer(p_link) m;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000'; END IF;
  v_points := coalesce((SELECT b.points FROM customer_balances b WHERE b.tenant_id = v_tenant AND b.customer_id = v_customer), 0);
  -- As app_loyalty_due and the shop's loyalty page count it (Milestone 5a), for this tenant: points
  -- already past due, then earned points due within 30 days less everything taken out and what is due.
  v_due := greatest(0, least(
    coalesce((SELECT sum(points) FROM loyalty_transactions WHERE tenant_id = v_tenant AND customer_id = v_customer
              AND points > 0 AND expires_at <= now()), 0)
    - coalesce((SELECT -sum(points) FROM loyalty_transactions WHERE tenant_id = v_tenant AND customer_id = v_customer
                AND points < 0), 0),
    v_points));
  v_soon := greatest(0, least(
    coalesce((SELECT sum(points) FROM loyalty_transactions WHERE tenant_id = v_tenant AND customer_id = v_customer
              AND points > 0 AND expires_at <= now() + interval '30 days'), 0)
    - coalesce((SELECT -sum(points) FROM loyalty_transactions WHERE tenant_id = v_tenant AND customer_id = v_customer
                AND points < 0), 0)
    - v_due,
    v_points));
  SELECT jsonb_build_object(
    'enabled', coalesce(ls.enabled, false), 'points', v_points,
    'pointValue', coalesce(ls.point_value, 100), 'earnAmount', coalesce(ls.earn_amount, 10000),
    'currency', t.base_currency, 'expiringSoon', v_soon,
    'items', coalesce((SELECT jsonb_agg(x.j ORDER BY x.id DESC) FROM (
        SELECT lt.id, jsonb_build_object('id', lt.id, 'kind', lt.kind, 'points', lt.points, 'saleId', lt.sale_id,
          'invoiceNo', s.invoice_no, 'expiresAt', lt.expires_at, 'at', lt.created_at) AS j
        FROM loyalty_transactions lt LEFT JOIN sales s ON s.tenant_id = lt.tenant_id AND s.id = lt.sale_id
        WHERE lt.tenant_id = v_tenant AND lt.customer_id = v_customer AND (p_before IS NULL OR lt.id < p_before)
        ORDER BY lt.id DESC LIMIT least(greatest(p_limit, 1), 101)) x), '[]'))
  INTO v_out
  FROM tenants t LEFT JOIN loyalty_settings ls ON ls.tenant_id = t.id
  WHERE t.id = v_tenant;
  RETURN v_out;
END $$;
--> statement-breakpoint

-- Customer AI ---------------------------------------------------------------------------------------
-- Whether the caller may use an AI feature through one of their links now, and their use this month.
-- reason is null when they may: otherwise link_not_active, customer_ai_off, ai_disabled,
-- feature_not_in_plan, ai_credits_exhausted or customer_ai_cap_reached. The platform's per-feature
-- switch and the provider are checked by the API.
CREATE FUNCTION app_customer_ai_access(p_link uuid, p_entitlement text)
RETURNS TABLE (tenant_id uuid, shop_name text, reason text, cap_credits int, used_micros bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid; v_name text; v_on boolean; v_cap int; v_used bigint; v_spent bigint; v_limit bigint;
BEGIN
  IF app_user_id() IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'AB000'; END IF;
  SELECT l.tenant_id, t.name INTO v_tenant, v_name FROM customer_shop_links l JOIN tenants t ON t.id = l.tenant_id
  WHERE l.id = p_link AND l.user_id = app_user_id() AND l.status = 'active';
  IF v_tenant IS NULL THEN
    RETURN QUERY SELECT NULL::uuid, NULL::text, 'link_not_active'::text, NULL::int, 0::bigint;
    RETURN;
  END IF;
  SELECT s.ai_enabled, s.ai_monthly_cap_credits INTO v_on, v_cap FROM customer_app_settings s WHERE s.tenant_id = v_tenant;
  v_used := coalesce((SELECT sum(r.cost_micros) FROM ai_requests r
    WHERE r.tenant_id = v_tenant AND r.user_id = app_user_id() AND r.channel = 'customer_app'
      AND r.created_at >= app_ai_month_start(v_tenant)), 0);
  IF NOT coalesce(v_on, false) OR NOT app_shop_accepts_links(v_tenant) THEN
    RETURN QUERY SELECT v_tenant, v_name, 'customer_ai_off'::text, v_cap, v_used; RETURN;
  END IF;
  IF NOT coalesce((SELECT a.enabled FROM ai_settings a WHERE a.tenant_id = v_tenant), true) THEN
    RETURN QUERY SELECT v_tenant, v_name, 'ai_disabled'::text, v_cap, v_used; RETURN;
  END IF;
  IF p_entitlement IS NOT NULL AND NOT app_feature_enabled(v_tenant, p_entitlement) THEN
    RETURN QUERY SELECT v_tenant, v_name, 'feature_not_in_plan'::text, v_cap, v_used; RETURN;
  END IF;
  v_limit := app_tenant_limit(v_tenant, 'ai_credits');
  v_spent := coalesce((SELECT sum(r.cost_micros) FROM ai_requests r
    WHERE r.tenant_id = v_tenant AND r.created_at >= app_ai_month_start(v_tenant)), 0);
  IF v_limit IS NOT NULL AND v_spent >= v_limit * 10000 THEN
    RETURN QUERY SELECT v_tenant, v_name, 'ai_credits_exhausted'::text, v_cap, v_used; RETURN;
  END IF;
  IF v_used >= v_cap::bigint * 10000 THEN
    RETURN QUERY SELECT v_tenant, v_name, 'customer_ai_cap_reached'::text, v_cap, v_used; RETURN;
  END IF;
  RETURN QUERY SELECT v_tenant, v_name, NULL::text, v_cap, v_used;
END $$;
--> statement-breakpoint
-- Logs a customer's model call in the paying shop's request log (any link of the caller's to that
-- shop, so a call that finishes after the link ended is still paid for). Returns the log id.
CREATE FUNCTION app_customer_ai_record(p_link uuid, p jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid; v_id uuid;
BEGIN
  IF app_user_id() IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'AB000'; END IF;
  SELECT l.tenant_id INTO v_tenant FROM customer_shop_links l WHERE l.id = p_link AND l.user_id = app_user_id();
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE = 'AB000'; END IF;
  IF (p->>'feature') NOT IN ('identification', 'care_assistant', 'compatibility_explanation') THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000';
  END IF;
  INSERT INTO ai_requests (tenant_id, user_id, channel, feature, provider, model, status, input_tokens, output_tokens,
    cache_read_tokens, cache_write_tokens, images, cost_micros, latency_ms, error_code, prompt_version, subject_type, subject_id)
  VALUES (v_tenant, app_user_id(), 'customer_app', p->>'feature', p->>'provider', p->>'model', p->>'status',
    coalesce((p->>'inputTokens')::int, 0), coalesce((p->>'outputTokens')::int, 0),
    coalesce((p->>'cacheReadTokens')::int, 0), coalesce((p->>'cacheWriteTokens')::int, 0),
    coalesce((p->>'images')::int, 0), coalesce((p->>'costMicros')::bigint, 0), coalesce((p->>'latencyMs')::int, 0),
    p->>'errorCode', p->>'promptVersion', p->>'subjectType', NULL)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;
--> statement-breakpoint
-- The shop's settings page: what its customers used through the app this month.
CREATE FUNCTION app_customer_ai_month(p_tenant uuid) RETURNS TABLE (used_micros bigint, customers int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT app_is_member_of(p_tenant) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
  RETURN QUERY SELECT coalesce(sum(r.cost_micros), 0)::bigint, count(DISTINCT r.user_id)::int
  FROM ai_requests r
  WHERE r.tenant_id = p_tenant AND r.channel = 'customer_app' AND r.created_at >= app_ai_month_start(p_tenant);
END $$;
--> statement-breakpoint
-- A customer AI photo is used once, by one identification, which keeps it 90 days from upload.
CREATE FUNCTION app_guard_customer_ai_photo() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.identification_id IS DISTINCT FROM OLD.identification_id THEN
    IF OLD.identification_id IS NOT NULL OR NEW.identification_id IS NULL
       OR OLD.deleted_at IS NOT NULL OR OLD.expires_at <= now() THEN
      RAISE EXCEPTION 'photo_unavailable' USING ERRCODE = 'AB000';
    END IF;
    NEW.expires_at := OLD.created_at + interval '90 days';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER customer_ai_photos_guard BEFORE UPDATE ON customer_ai_photos FOR EACH ROW EXECUTE FUNCTION app_guard_customer_ai_photo();
--> statement-breakpoint
CREATE TRIGGER customer_ai_photos_no_delete BEFORE DELETE ON customer_ai_photos FOR EACH ROW EXECUTE FUNCTION app_guard_append_only();
--> statement-breakpoint
CREATE TRIGGER customer_identifications_no_update BEFORE UPDATE ON customer_identifications FOR EACH ROW EXECUTE FUNCTION app_guard_append_only();
--> statement-breakpoint
-- Deleting an identification (the owner may) expires its photos, so the worker removes them.
CREATE FUNCTION app_customer_identification_deleted() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE customer_ai_photos SET expires_at = now()
  WHERE identification_id = OLD.id AND owner_user_id = OLD.owner_user_id AND deleted_at IS NULL;
  RETURN OLD;
END $$;
--> statement-breakpoint
CREATE TRIGGER customer_identifications_deleted AFTER DELETE ON customer_identifications FOR EACH ROW EXECUTE FUNCTION app_customer_identification_deleted();
--> statement-breakpoint
CREATE TRIGGER customer_ai_conversations_expiry BEFORE INSERT OR UPDATE ON customer_ai_conversations FOR EACH ROW EXECUTE FUNCTION app_ai_conversation_expiry();
--> statement-breakpoint
CREATE TRIGGER customer_ai_messages_no_update BEFORE UPDATE ON customer_ai_messages FOR EACH ROW EXECUTE FUNCTION app_guard_append_only();
--> statement-breakpoint
-- The worker's photo clean-up now covers customers' photos too (same as 0031 otherwise).
CREATE OR REPLACE FUNCTION app_ai_photos_claim(p_limit int) RETURNS TABLE (id uuid, storage_key text)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH shop AS (
    UPDATE ai_photos p SET deleted_at = now()
    WHERE p.id IN (
      SELECT d.id FROM ai_photos d
      WHERE d.deleted_at IS NULL AND d.expires_at <= now()
      ORDER BY d.expires_at
      LIMIT least(greatest(p_limit, 1), 500)
      FOR UPDATE SKIP LOCKED)
    RETURNING p.id, p.storage_key),
  mine AS (
    UPDATE customer_ai_photos p SET deleted_at = now()
    WHERE p.id IN (
      SELECT d.id FROM customer_ai_photos d
      WHERE d.deleted_at IS NULL AND d.expires_at <= now()
      ORDER BY d.expires_at
      LIMIT least(greatest(p_limit, 1), 500)
      FOR UPDATE SKIP LOCKED)
    RETURNING p.id, p.storage_key)
  SELECT id, storage_key FROM shop UNION ALL SELECT id, storage_key FROM mine
$$;
--> statement-breakpoint
-- The worker's thread purge now covers customers' care threads too (same as 0033 otherwise).
CREATE OR REPLACE FUNCTION app_ai_conversations_purge(p_limit int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_ids uuid[]; v_mine int;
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
  DELETE FROM customer_ai_conversations WHERE id IN (
    SELECT c.id FROM customer_ai_conversations c
    WHERE c.expires_at <= now()
    ORDER BY c.expires_at
    LIMIT least(greatest(p_limit, 1), 500)
    FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS v_mine = ROW_COUNT;
  RETURN cardinality(v_ids) + v_mine;
END $$;
--> statement-breakpoint

-- Grants ---------------------------------------------------------------------------------------------
GRANT SELECT ON customer_crm_links TO abos_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON customer_ai_photos TO abos_app;
--> statement-breakpoint
GRANT UPDATE (identification_id) ON customer_ai_photos TO abos_app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON customer_identifications, customer_ai_conversations TO abos_app;
--> statement-breakpoint
GRANT UPDATE (message_count, last_message_at) ON customer_ai_conversations TO abos_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON customer_ai_messages TO abos_app;
--> statement-breakpoint
GRANT UPDATE (ai_enabled, ai_monthly_cap_credits) ON customer_app_settings TO abos_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_crm_link_propose(uuid, uuid), app_crm_link_decide(uuid, boolean, text),
  app_crm_link_end(uuid, text), app_crm_link_new_member_code(uuid, text), app_crm_record_label(uuid),
  app_customer_by_member_code(text),
  app_my_crm_customer(uuid), app_my_purchases(uuid, uuid, int), app_my_purchase(uuid, uuid),
  app_my_loyalty(uuid, uuid, int), app_customer_ai_access(uuid, text), app_customer_ai_record(uuid, jsonb),
  app_customer_ai_month(uuid) TO abos_app;
--> statement-breakpoint

-- Row-level security ---------------------------------------------------------------------------------
ALTER TABLE customer_crm_links ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY customer_crm_links_select ON customer_crm_links FOR SELECT USING (
  user_id = app_user_id()
  OR (tenant_id = app_tenant_id() AND app_membership_id() IS NOT NULL AND app_is_member()
      AND (app_has_permission('customer_aquariums.read') OR app_has_permission('customer_app.manage'))));
--> statement-breakpoint
ALTER TABLE customer_ai_photos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY customer_ai_photos_select ON customer_ai_photos FOR SELECT USING (owner_user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY customer_ai_photos_insert ON customer_ai_photos FOR INSERT WITH CHECK (
  owner_user_id = app_user_id() AND identification_id IS NULL AND deleted_at IS NULL);
--> statement-breakpoint
CREATE POLICY customer_ai_photos_update ON customer_ai_photos FOR UPDATE USING (owner_user_id = app_user_id()) WITH CHECK (owner_user_id = app_user_id());
--> statement-breakpoint
ALTER TABLE customer_identifications ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY customer_identifications_select ON customer_identifications FOR SELECT USING (owner_user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY customer_identifications_insert ON customer_identifications FOR INSERT WITH CHECK (
  owner_user_id = app_user_id()
  AND (aquarium_id IS NULL OR EXISTS (SELECT 1 FROM customer_aquariums a WHERE a.id = aquarium_id AND a.owner_user_id = app_user_id())));
--> statement-breakpoint
CREATE POLICY customer_identifications_delete ON customer_identifications FOR DELETE USING (owner_user_id = app_user_id());
--> statement-breakpoint
ALTER TABLE customer_ai_conversations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY customer_ai_conversations_owner ON customer_ai_conversations FOR ALL USING (owner_user_id = app_user_id())
  WITH CHECK (owner_user_id = app_user_id()
    AND (aquarium_id IS NULL OR EXISTS (SELECT 1 FROM customer_aquariums a WHERE a.id = aquarium_id AND a.owner_user_id = app_user_id())));
--> statement-breakpoint
ALTER TABLE customer_ai_messages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY customer_ai_messages_select ON customer_ai_messages FOR SELECT USING (owner_user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY customer_ai_messages_insert ON customer_ai_messages FOR INSERT WITH CHECK (owner_user_id = app_user_id());
