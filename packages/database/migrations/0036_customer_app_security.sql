-- Milestone 10a (ADR-036): the customer app. Aquariums and everything under them belong to the
-- customer (owner_user_id), not to a shop: owner-only RLS. A shop reads an aquarium only while the
-- customer shares it through an active grant on an active link, with customer_aquariums.read and the
-- customer_aquariums plan feature, and each read is logged in aquarium_share_reads, which the owner
-- sees. Only real members of the shop read: platform support access to a tenant (ADR-020) does not
-- reach customer data, which the customer shared with the shop, not with ABOS. Shops never write
-- customer rows. Notifications are written only by the functions below.

-- Helpers -------------------------------------------------------------------------------------------
-- Platform support's read-only access to a tenant (ADR-020) leaves out customer data, which customers
-- shared with the shop, not with ABOS (same as 0004 otherwise).
CREATE OR REPLACE FUNCTION app_my_permissions() RETURNS SETOF text LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT p.key FROM permissions p WHERE app_is_owner()
  UNION
  SELECT rp.permission_key
  FROM memberships m
  JOIN membership_roles mr ON mr.membership_id = m.id
  JOIN role_permissions rp ON rp.role_id = mr.role_id
  WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id() AND m.status = 'active'
  UNION
  SELECT p.key FROM permissions p
  WHERE p.key LIKE '%.read' AND p.key <> 'customer_aquariums.read'
    AND app_membership_id() IS NULL AND app_support_active()
$$;
--> statement-breakpoint
-- Whether the current tenant may read this aquarium now (an active grant on an active link).
CREATE FUNCTION app_aquarium_shared(p_aquarium uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT app_tenant_id() IS NOT NULL AND app_membership_id() IS NOT NULL AND app_is_member()
    AND app_can('customer_aquariums.read', 'customer_aquariums')
    AND EXISTS (
      SELECT 1 FROM aquarium_share_grants g
      JOIN customer_shop_links l ON l.tenant_id = g.tenant_id AND l.id = g.link_id
      WHERE g.aquarium_id = p_aquarium AND g.tenant_id = app_tenant_id()
        AND g.status = 'active' AND l.status = 'active')
$$;
--> statement-breakpoint
-- A shop that accepts customer links: active, with the plan feature and a link code.
CREATE FUNCTION app_shop_accepts_links(p_tenant uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM tenants t JOIN customer_app_settings s ON s.tenant_id = t.id
    WHERE t.id = p_tenant AND t.status = 'active')
    AND app_feature_enabled(p_tenant, 'customer_aquariums')
$$;
--> statement-breakpoint
-- The shop behind a link code, for a signed-in user; nothing when the code is unknown or the shop
-- does not accept links now.
CREATE FUNCTION app_shop_by_link_code(p_code text) RETURNS TABLE (tenant_id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.id, t.name FROM customer_app_settings s JOIN tenants t ON t.id = s.tenant_id
  WHERE app_user_id() IS NOT NULL AND s.link_code = p_code AND app_shop_accepts_links(t.id)
$$;
--> statement-breakpoint
-- Names of the shops the caller has ever linked to (customers cannot read tenants otherwise).
CREATE FUNCTION app_my_linked_shops() RETURNS TABLE (tenant_id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT DISTINCT t.id, t.name FROM customer_shop_links l JOIN tenants t ON t.id = l.tenant_id
  WHERE l.user_id = app_user_id()
$$;
--> statement-breakpoint

-- Guards ---------------------------------------------------------------------------------------------
-- Links only end; ending one revokes its shares and, when the shop ended it, tells the customer.
CREATE FUNCTION app_guard_shop_link() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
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
CREATE TRIGGER customer_shop_links_guard BEFORE UPDATE ON customer_shop_links FOR EACH ROW EXECUTE FUNCTION app_guard_shop_link();
--> statement-breakpoint
-- A share starts on the customer's own active link and only ends (revoked).
CREATE FUNCTION app_guard_share_grant() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'active' OR NOT EXISTS (
      SELECT 1 FROM customer_shop_links l
      WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.link_id AND l.user_id = NEW.user_id AND l.status = 'active') THEN
      RAISE EXCEPTION 'link_not_active' USING ERRCODE = 'AB000';
    END IF;
    NEW.granted_at := now();
    NEW.revoked_at := NULL;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'active' OR NEW.status <> 'revoked' OR NEW.tenant_id <> OLD.tenant_id
     OR NEW.user_id <> OLD.user_id OR NEW.aquarium_id <> OLD.aquarium_id OR NEW.link_id <> OLD.link_id
     OR NEW.granted_at <> OLD.granted_at THEN
    RAISE EXCEPTION 'link_not_active' USING ERRCODE = 'AB000';
  END IF;
  NEW.revoked_at := now();
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER aquarium_share_grants_guard BEFORE INSERT OR UPDATE ON aquarium_share_grants FOR EACH ROW EXECUTE FUNCTION app_guard_share_grant();
--> statement-breakpoint
CREATE TRIGGER aquarium_share_reads_no_update BEFORE UPDATE ON aquarium_share_reads FOR EACH ROW EXECUTE FUNCTION app_guard_append_only();
--> statement-breakpoint
CREATE TRIGGER customer_aquariums_touch BEFORE UPDATE ON customer_aquariums FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER customer_aquarium_inhabitants_touch BEFORE UPDATE ON customer_aquarium_inhabitants FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER customer_reminders_touch BEFORE UPDATE ON customer_reminders FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint

-- Worker functions (no user in context: the API never calls them) -----------------------------------
-- Reminders due now, with the owner's live push tokens.
CREATE FUNCTION app_customer_reminders_due(p_limit int) RETURNS TABLE (
  id uuid, user_id uuid, kind text, title text, task text, aquarium_id uuid, aquarium_name text,
  every_days int, times text[], starts_on date, time_zone text, next_due_at timestamptz, tokens text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF app_user_id() IS NOT NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
  RETURN QUERY
  SELECT r.id, r.owner_user_id, r.kind, r.title, r.task, r.aquarium_id, a.name,
         r.every_days, r.times, r.starts_on, r.time_zone, r.next_due_at,
         coalesce((SELECT array_agg(d.token ORDER BY d.last_seen_at DESC) FROM push_devices d
                   WHERE d.user_id = r.owner_user_id AND d.disabled_at IS NULL), '{}')
  FROM customer_reminders r LEFT JOIN customer_aquariums a ON a.id = r.aquarium_id
  WHERE r.active AND r.next_due_at <= now()
  ORDER BY r.next_due_at
  LIMIT least(greatest(p_limit, 1), 500);
END $$;
--> statement-breakpoint
-- Fires one reminder once: writes its notification and moves it to its next time. Returns the
-- notification id, or null when the reminder moved on already (another round, an edit, switched off).
-- Times compare to the millisecond, the precision the worker reads them with.
CREATE FUNCTION app_customer_reminder_fire(p_id uuid, p_due timestamptz, p_next timestamptz, p_title text, p_body text, p_data jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_user uuid; v_id uuid;
BEGIN
  IF app_user_id() IS NOT NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
  IF p_next <= p_due THEN RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000'; END IF;
  UPDATE customer_reminders SET next_due_at = p_next, last_fired_at = now()
  WHERE id = p_id AND active
    AND date_trunc('milliseconds', next_due_at) = date_trunc('milliseconds', p_due)
  RETURNING owner_user_id INTO v_user;
  IF v_user IS NULL THEN RETURN NULL; END IF;
  INSERT INTO user_notifications (user_id, kind, title, body, data)
  VALUES (v_user, 'reminder', left(p_title, 120), left(p_body, 500), coalesce(p_data, '{}'))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;
--> statement-breakpoint
-- Expo said the device no longer accepts pushes.
CREATE FUNCTION app_push_device_disable(p_token text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF app_user_id() IS NOT NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
  UPDATE push_devices SET disabled_at = now() WHERE token = p_token AND disabled_at IS NULL;
END $$;
--> statement-breakpoint
-- Registers the caller's device for push. A token belongs to one device, so it moves to whoever
-- signed in on that device last. Returns the device row id.
CREATE FUNCTION app_push_device_register(p_token text, p_platform text, p_name text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  IF app_user_id() IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'AB000'; END IF;
  INSERT INTO push_devices (user_id, token, platform, device_name)
  VALUES (app_user_id(), p_token, p_platform, p_name)
  ON CONFLICT (token) DO UPDATE SET user_id = excluded.user_id, platform = excluded.platform,
    device_name = excluded.device_name, last_seen_at = now(), disabled_at = NULL
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;
--> statement-breakpoint
-- Notifications are kept 90 days.
CREATE FUNCTION app_user_notifications_purge(p_limit int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_n int;
BEGIN
  IF app_user_id() IS NOT NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'AB000'; END IF;
  DELETE FROM user_notifications WHERE id IN (
    SELECT id FROM user_notifications WHERE created_at < now() - interval '90 days'
    ORDER BY created_at LIMIT least(greatest(p_limit, 1), 5000));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;
--> statement-breakpoint

-- Grants ---------------------------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON customer_aquariums, customer_aquarium_equipment, customer_aquarium_inhabitants, customer_reminders TO abos_app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON customer_water_tests, customer_water_readings, customer_maintenance_logs TO abos_app;
--> statement-breakpoint
GRANT SELECT ON user_notifications TO abos_app;
--> statement-breakpoint
GRANT UPDATE (read_at) ON user_notifications TO abos_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON push_devices TO abos_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON customer_app_settings TO abos_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON customer_shop_links, aquarium_share_grants TO abos_app;
--> statement-breakpoint
GRANT UPDATE (status, ended_by) ON customer_shop_links TO abos_app;
--> statement-breakpoint
GRANT UPDATE (status) ON aquarium_share_grants TO abos_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON aquarium_share_reads TO abos_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_aquarium_shared(uuid), app_shop_accepts_links(uuid), app_shop_by_link_code(text), app_my_linked_shops(),
  app_customer_reminders_due(int), app_customer_reminder_fire(uuid, timestamptz, timestamptz, text, text, jsonb),
  app_push_device_disable(text), app_user_notifications_purge(int), app_push_device_register(text, text, text) TO abos_app;
--> statement-breakpoint

-- Row-level security: customer-owned rows ---------------------------------------------------------
ALTER TABLE customer_aquariums ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY customer_aquariums_owner ON customer_aquariums FOR ALL USING (owner_user_id = app_user_id()) WITH CHECK (owner_user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY customer_aquariums_shared ON customer_aquariums FOR SELECT USING (app_aquarium_shared(id));
--> statement-breakpoint
ALTER TABLE customer_aquarium_equipment ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY customer_aquarium_equipment_owner ON customer_aquarium_equipment FOR ALL USING (owner_user_id = app_user_id()) WITH CHECK (owner_user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY customer_aquarium_equipment_shared ON customer_aquarium_equipment FOR SELECT USING (app_aquarium_shared(aquarium_id));
--> statement-breakpoint
ALTER TABLE customer_aquarium_inhabitants ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY customer_aquarium_inhabitants_owner ON customer_aquarium_inhabitants FOR ALL USING (owner_user_id = app_user_id()) WITH CHECK (owner_user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY customer_aquarium_inhabitants_shared ON customer_aquarium_inhabitants FOR SELECT USING (app_aquarium_shared(aquarium_id));
--> statement-breakpoint
ALTER TABLE customer_water_tests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY customer_water_tests_owner ON customer_water_tests FOR ALL USING (owner_user_id = app_user_id()) WITH CHECK (owner_user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY customer_water_tests_shared ON customer_water_tests FOR SELECT USING (app_aquarium_shared(aquarium_id));
--> statement-breakpoint
ALTER TABLE customer_water_readings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY customer_water_readings_owner ON customer_water_readings FOR ALL USING (owner_user_id = app_user_id()) WITH CHECK (owner_user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY customer_water_readings_shared ON customer_water_readings FOR SELECT USING (app_aquarium_shared(aquarium_id));
--> statement-breakpoint
ALTER TABLE customer_maintenance_logs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY customer_maintenance_logs_owner ON customer_maintenance_logs FOR ALL USING (owner_user_id = app_user_id()) WITH CHECK (owner_user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY customer_maintenance_logs_shared ON customer_maintenance_logs FOR SELECT USING (app_aquarium_shared(aquarium_id));
--> statement-breakpoint
ALTER TABLE customer_reminders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY customer_reminders_owner ON customer_reminders FOR ALL USING (owner_user_id = app_user_id()) WITH CHECK (owner_user_id = app_user_id());
--> statement-breakpoint
ALTER TABLE user_notifications ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY user_notifications_owner_select ON user_notifications FOR SELECT USING (user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY user_notifications_owner_update ON user_notifications FOR UPDATE USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
--> statement-breakpoint
ALTER TABLE push_devices ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY push_devices_owner ON push_devices FOR ALL USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
--> statement-breakpoint

-- Row-level security: the shop's side -----------------------------------------------------------------
ALTER TABLE customer_app_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY customer_app_settings_select ON customer_app_settings FOR SELECT USING (tenant_id = app_tenant_id() AND app_membership_id() IS NOT NULL AND app_is_member());
--> statement-breakpoint
CREATE POLICY customer_app_settings_insert ON customer_app_settings FOR INSERT WITH CHECK (tenant_id = app_tenant_id() AND app_can('customer_app.manage', 'customer_aquariums'));
--> statement-breakpoint
CREATE POLICY customer_app_settings_update ON customer_app_settings FOR UPDATE USING (tenant_id = app_tenant_id() AND app_can('customer_app.manage', 'customer_aquariums')) WITH CHECK (tenant_id = app_tenant_id() AND app_can('customer_app.manage', 'customer_aquariums'));
--> statement-breakpoint
ALTER TABLE customer_shop_links ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY customer_shop_links_select ON customer_shop_links FOR SELECT USING (
  user_id = app_user_id()
  OR (tenant_id = app_tenant_id() AND app_membership_id() IS NOT NULL AND app_is_member()
      AND (app_has_permission('customer_aquariums.read') OR app_has_permission('customer_app.manage'))));
--> statement-breakpoint
CREATE POLICY customer_shop_links_insert ON customer_shop_links FOR INSERT WITH CHECK (user_id = app_user_id() AND status = 'active' AND app_shop_accepts_links(tenant_id));
--> statement-breakpoint
CREATE POLICY customer_shop_links_update ON customer_shop_links FOR UPDATE
  USING (user_id = app_user_id() OR (tenant_id = app_tenant_id() AND app_has_permission('customer_app.manage')))
  WITH CHECK (user_id = app_user_id() OR (tenant_id = app_tenant_id() AND app_has_permission('customer_app.manage')));
--> statement-breakpoint
ALTER TABLE aquarium_share_grants ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY aquarium_share_grants_select ON aquarium_share_grants FOR SELECT USING (
  user_id = app_user_id()
  OR (tenant_id = app_tenant_id() AND app_membership_id() IS NOT NULL AND app_is_member()
      AND (app_has_permission('customer_aquariums.read') OR app_has_permission('customer_app.manage'))));
--> statement-breakpoint
CREATE POLICY aquarium_share_grants_insert ON aquarium_share_grants FOR INSERT WITH CHECK (user_id = app_user_id() AND app_shop_accepts_links(tenant_id));
--> statement-breakpoint
CREATE POLICY aquarium_share_grants_update ON aquarium_share_grants FOR UPDATE USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
--> statement-breakpoint
ALTER TABLE aquarium_share_reads ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY aquarium_share_reads_select ON aquarium_share_reads FOR SELECT USING (
  owner_user_id = app_user_id() OR (tenant_id = app_tenant_id() AND app_has_permission('audit.read')));
--> statement-breakpoint
CREATE POLICY aquarium_share_reads_insert ON aquarium_share_reads FOR INSERT WITH CHECK (
  tenant_id = app_tenant_id() AND actor_user_id = app_user_id() AND app_aquarium_shared(aquarium_id)
  AND EXISTS (SELECT 1 FROM aquarium_share_grants g WHERE g.tenant_id = aquarium_share_reads.tenant_id
              AND g.id = aquarium_share_reads.grant_id AND g.aquarium_id = aquarium_share_reads.aquarium_id
              AND g.status = 'active'));
