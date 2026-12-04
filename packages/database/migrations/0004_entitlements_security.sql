-- Milestone 2: entitlements, usage limits, platform staff, support access and catalog security
-- (ADR-006, ADR-019, ADR-020). Same conventions as 0001: abos_app has no BYPASSRLS, custom errors
-- use SQLSTATE AB000 with the API error code as the message.

-- Platform staff ------------------------------------------------------------------------------------
CREATE FUNCTION app_platform_has(p_permission text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM platform_staff s
    JOIN users u ON u.id = s.user_id AND u.status = 'active'
    JOIN platform_role_permissions p ON p.role_key = s.role
    WHERE s.user_id = app_user_id() AND p.permission_key = p_permission)
$$;
--> statement-breakpoint
CREATE FUNCTION app_is_platform_staff() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM platform_staff s JOIN users u ON u.id = s.user_id AND u.status = 'active'
                 WHERE s.user_id = app_user_id())
$$;
--> statement-breakpoint

-- Support access: a platform staff member with a live grant reads one tenant, read-only ----------
CREATE FUNCTION app_support_active_for(p_tenant uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT p_tenant IS NOT NULL
    AND EXISTS (SELECT 1 FROM support_access_grants g
                WHERE g.tenant_id = p_tenant AND g.staff_user_id = app_user_id()
                  AND g.revoked_at IS NULL AND g.expires_at > now())
    AND app_platform_has('platform.support.access')
$$;
--> statement-breakpoint
CREATE FUNCTION app_support_active() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT app_support_active_for(app_tenant_id()) $$;
--> statement-breakpoint

-- Membership helpers now also admit support access. Support holds only the *.read permissions, so
-- every write policy (which checks a manage permission) still refuses it.
CREATE OR REPLACE FUNCTION app_is_member() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT app_membership_id() IS NOT NULL OR app_support_active() $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_is_member_of(p_tenant uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM memberships m
    WHERE m.tenant_id = p_tenant AND m.user_id = app_user_id() AND m.status = 'active')
  OR app_support_active_for(p_tenant)
$$;
--> statement-breakpoint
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
  WHERE p.key LIKE '%.read' AND app_membership_id() IS NULL AND app_support_active()
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_branch_visible(p_branch uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM memberships m
    JOIN branches b ON b.id = p_branch AND b.tenant_id = m.tenant_id
    WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id() AND m.status = 'active'
      AND (m.is_owner OR m.all_branches OR EXISTS (
        SELECT 1 FROM membership_branches mb WHERE mb.membership_id = m.id AND mb.branch_id = p_branch)))
  OR (app_support_active() AND EXISTS (SELECT 1 FROM branches b WHERE b.id = p_branch AND b.tenant_id = app_tenant_id()))
$$;
--> statement-breakpoint

-- Entitlements (ADR-019) ---------------------------------------------------------------------------
-- What the subscription means now. Live states: trialing, active, past_due. A paid period that
-- ended less than 7 days ago is past_due (grace); after that, expired.
CREATE FUNCTION app_subscription_state(p_tenant uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT coalesce((
    SELECT CASE
      WHEN s.status = 'canceled' THEN 'canceled'
      WHEN s.status = 'trialing' THEN CASE WHEN s.trial_ends_at > now() THEN 'trialing' ELSE 'expired' END
      WHEN s.current_period_end IS NULL OR s.current_period_end > now() THEN s.status
      WHEN s.current_period_end > now() - interval '7 days' THEN 'past_due'
      ELSE 'expired' END
    FROM tenant_subscriptions s WHERE s.tenant_id = p_tenant), 'none')
$$;
--> statement-breakpoint
CREATE FUNCTION app_feature_enabled(p_tenant uuid, p_key text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT app_subscription_state(p_tenant) IN ('trialing', 'active', 'past_due') AND coalesce(
    (SELECT o.enabled FROM tenant_entitlement_overrides o
     WHERE o.tenant_id = p_tenant AND o.key = p_key AND o.enabled IS NOT NULL
       AND (o.expires_at IS NULL OR o.expires_at > now())),
    (SELECT pe.enabled FROM tenant_subscriptions s
     JOIN plan_entitlements pe ON pe.plan_id = s.plan_id AND pe.key = p_key
     WHERE s.tenant_id = p_tenant),
    false)
$$;
--> statement-breakpoint
CREATE FUNCTION app_has_feature(p_key text) RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT app_feature_enabled(app_tenant_id(), p_key) $$;
--> statement-breakpoint
-- A tenant's limit: a live override wins, then the plan; a key the plan lacks is 0. Null: unlimited.
CREATE FUNCTION app_tenant_limit(p_tenant uuid, p_key text) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN o.id IS NOT NULL THEN o.limit_value
              WHEN pe.plan_id IS NOT NULL THEN pe.limit_value
              ELSE 0 END
  FROM (SELECT p_tenant AS t) x
  LEFT JOIN tenant_entitlement_overrides o
    ON o.tenant_id = x.t AND o.key = p_key AND (o.expires_at IS NULL OR o.expires_at > now())
  LEFT JOIN tenant_subscriptions s ON s.tenant_id = x.t
  LEFT JOIN plan_entitlements pe ON pe.plan_id = s.plan_id AND pe.key = p_key
$$;
--> statement-breakpoint
-- Current usage of a counted limit. VOLATILE on purpose: inside the limit trigger each count must
-- see rows committed while it waited for the lock.
CREATE FUNCTION app_usage(p_tenant uuid, p_key text) RETURNS bigint LANGUAGE plpgsql VOLATILE SECURITY DEFINER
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
    ELSE RETURN 0;
  END CASE;
END $$;
--> statement-breakpoint
-- Enforces a limit on insert (and on reactivation for branches and warehouses). A transaction-level
-- advisory lock per tenant and limit serializes concurrent requests, so the last place is taken
-- once. Only API connections (session user abos_app) are limited; migrations and tests are not.
CREATE FUNCTION app_guard_limit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE
  v_key text := TG_ARGV[0];
  v_limit bigint;
BEGIN
  IF session_user <> 'abos_app' THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME IN ('branches', 'warehouses') THEN
    IF NEW.status <> 'active' OR (TG_OP = 'UPDATE' AND OLD.status = 'active') THEN RETURN NEW; END IF;
  ELSIF TG_TABLE_NAME = 'invitations' AND NEW.status <> 'pending' THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('abos.limit.' || v_key), hashtext(NEW.tenant_id::text));
  v_limit := app_tenant_limit(NEW.tenant_id, v_key);
  IF v_limit IS NOT NULL AND app_usage(NEW.tenant_id, v_key) >= v_limit THEN
    RAISE EXCEPTION 'plan_limit_reached' USING ERRCODE = 'AB000', DETAIL = v_key;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER branches_limit BEFORE INSERT OR UPDATE OF status ON branches
  FOR EACH ROW EXECUTE FUNCTION app_guard_limit('branches');
--> statement-breakpoint
CREATE TRIGGER warehouses_limit BEFORE INSERT OR UPDATE OF status ON warehouses
  FOR EACH ROW EXECUTE FUNCTION app_guard_limit('warehouses');
--> statement-breakpoint
CREATE TRIGGER invitations_limit BEFORE INSERT ON invitations
  FOR EACH ROW EXECUTE FUNCTION app_guard_limit('members');
--> statement-breakpoint

-- Tenant creation now starts a trial on the default trial plan and adds the spec's starting
-- product categories (spec §3.2). The subscription comes first: the branch insert is limit-checked.
CREATE OR REPLACE FUNCTION app_create_tenant(
  p_name text, p_slug text, p_country text, p_currency text, p_timezone text,
  p_branch_code text, p_branch_name text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user uuid := app_user_id();
  v_tenant uuid;
  v_branch uuid;
  v_plan uuid;
  v_trial_days int;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'AB000'; END IF;
  IF NOT EXISTS (SELECT 1 FROM users u WHERE u.id = v_user AND u.status = 'active' AND u.email_verified_at IS NOT NULL) THEN
    RAISE EXCEPTION 'email_not_verified' USING ERRCODE = 'AB000';
  END IF;
  IF EXISTS (SELECT 1 FROM tenants t WHERE t.slug = p_slug) THEN
    RAISE EXCEPTION 'slug_taken' USING ERRCODE = 'AB000';
  END IF;
  SELECT p.id, p.trial_days INTO v_plan, v_trial_days FROM subscription_plans p
    WHERE p.trial_default AND p.status = 'active';
  IF v_plan IS NULL THEN RAISE EXCEPTION 'plan_not_configured' USING ERRCODE = 'AB000'; END IF;

  INSERT INTO tenants (name, slug, country, base_currency, timezone, created_by)
  VALUES (p_name, p_slug, p_country, p_currency, p_timezone, v_user) RETURNING id INTO v_tenant;
  INSERT INTO tenant_subscriptions (tenant_id, plan_id, status, trial_ends_at)
  VALUES (v_tenant, v_plan, 'trialing', now() + make_interval(days => v_trial_days));
  INSERT INTO memberships (tenant_id, user_id, is_owner, all_branches) VALUES (v_tenant, v_user, true, true);
  INSERT INTO roles (tenant_id, key, name, description, is_system)
    SELECT v_tenant, sr.key, sr.name, sr.description, true FROM system_roles sr;
  INSERT INTO role_permissions (tenant_id, role_id, permission_key)
    SELECT v_tenant, r.id, s.permission_key FROM roles r JOIN system_role_permissions s ON s.role_key = r.key
    WHERE r.tenant_id = v_tenant;
  INSERT INTO branches (tenant_id, code, name, timezone) VALUES (v_tenant, p_branch_code, p_branch_name, p_timezone)
    RETURNING id INTO v_branch;
  INSERT INTO warehouses (tenant_id, branch_id, code, name, kind)
    VALUES (v_tenant, v_branch, p_branch_code, p_branch_name || ' store', 'store');
  INSERT INTO product_categories (tenant_id, name)
    SELECT v_tenant, c FROM unnest(ARRAY['Fish food', 'Aquarium filters', 'Pumps', 'Lighting', 'Heaters',
      'Substrates', 'Fertilizers', 'Water conditioners', 'Test kits', 'Aquarium medications', 'Accessories']) AS c;
  RETURN v_tenant;
END $$;
--> statement-breakpoint

-- Grants --------------------------------------------------------------------------------------------
GRANT SELECT ON entitlement_keys, platform_role_permissions, platform_staff TO abos_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON subscription_plans, tenant_subscriptions, support_access_grants TO abos_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON plan_entitlements, tenant_entitlement_overrides TO abos_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON product_categories, products, product_variants TO abos_app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON product_barcodes TO abos_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON variant_branch_prices, product_images TO abos_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_subscription_state(uuid), app_feature_enabled(uuid, text), app_tenant_limit(uuid, text),
  app_usage(uuid, text) TO abos_app;
--> statement-breakpoint

-- Platform policies on Milestone 1 tables -------------------------------------------------------
CREATE POLICY tenants_platform_select ON tenants FOR SELECT USING (app_platform_has('platform.tenants.read'));
--> statement-breakpoint
CREATE POLICY tenants_platform_update ON tenants FOR UPDATE
  USING (app_platform_has('platform.tenants.manage')) WITH CHECK (app_platform_has('platform.tenants.manage'));
--> statement-breakpoint
CREATE POLICY memberships_platform_select ON memberships FOR SELECT USING (app_platform_has('platform.tenants.read'));
--> statement-breakpoint
-- Platform actions are audited with action 'platform.*', in the affected tenant's log when there is one.
CREATE POLICY audit_logs_platform_insert ON audit_logs FOR INSERT
  WITH CHECK (app_is_platform_staff() AND action LIKE 'platform.%');
--> statement-breakpoint
CREATE POLICY audit_logs_platform_select ON audit_logs FOR SELECT
  USING (app_platform_has('platform.audit.read') AND action LIKE 'platform.%');
--> statement-breakpoint
CREATE POLICY outbox_events_platform_insert ON outbox_events FOR INSERT WITH CHECK (app_is_platform_staff());
--> statement-breakpoint

-- Custom roles need the plan feature (spec §14, Enterprise "custom permissions").
DROP POLICY roles_insert ON roles;
--> statement-breakpoint
CREATE POLICY roles_insert ON roles FOR INSERT WITH CHECK (
  tenant_id = app_tenant_id() AND NOT is_system AND app_has_permission('roles.manage')
  AND app_has_feature('access.custom_roles'));
--> statement-breakpoint
DROP POLICY roles_update ON roles;
--> statement-breakpoint
CREATE POLICY roles_update ON roles FOR UPDATE
  USING (tenant_id = app_tenant_id() AND NOT is_system AND app_has_permission('roles.manage'))
  WITH CHECK (tenant_id = app_tenant_id() AND NOT is_system AND app_has_permission('roles.manage')
    AND app_has_feature('access.custom_roles'));
--> statement-breakpoint
DROP POLICY role_permissions_insert ON role_permissions;
--> statement-breakpoint
CREATE POLICY role_permissions_insert ON role_permissions FOR INSERT WITH CHECK (
  tenant_id = app_tenant_id() AND app_has_permission('roles.manage') AND app_has_feature('access.custom_roles')
  AND EXISTS (SELECT 1 FROM roles r WHERE r.id = role_id AND NOT r.is_system));
--> statement-breakpoint

-- Plans and subscriptions ---------------------------------------------------------------------------
ALTER TABLE subscription_plans ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Plans are not secret; the API lists only public, active ones to tenants.
CREATE POLICY subscription_plans_select ON subscription_plans FOR SELECT USING (true);
--> statement-breakpoint
CREATE POLICY subscription_plans_insert ON subscription_plans FOR INSERT
  WITH CHECK (app_platform_has('platform.plans.manage'));
--> statement-breakpoint
CREATE POLICY subscription_plans_update ON subscription_plans FOR UPDATE
  USING (app_platform_has('platform.plans.manage')) WITH CHECK (app_platform_has('platform.plans.manage'));
--> statement-breakpoint
ALTER TABLE plan_entitlements ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY plan_entitlements_select ON plan_entitlements FOR SELECT USING (true);
--> statement-breakpoint
CREATE POLICY plan_entitlements_write ON plan_entitlements FOR ALL
  USING (app_platform_has('platform.plans.manage')) WITH CHECK (app_platform_has('platform.plans.manage'));
--> statement-breakpoint

ALTER TABLE tenant_subscriptions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_subscriptions_select ON tenant_subscriptions FOR SELECT USING (
  (tenant_id = app_tenant_id() AND app_is_member()) OR app_platform_has('platform.tenants.read'));
--> statement-breakpoint
CREATE POLICY tenant_subscriptions_insert ON tenant_subscriptions FOR INSERT
  WITH CHECK (app_platform_has('platform.subscriptions.manage'));
--> statement-breakpoint
CREATE POLICY tenant_subscriptions_update ON tenant_subscriptions FOR UPDATE
  USING (app_platform_has('platform.subscriptions.manage'))
  WITH CHECK (app_platform_has('platform.subscriptions.manage'));
--> statement-breakpoint

ALTER TABLE tenant_entitlement_overrides ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_entitlement_overrides_select ON tenant_entitlement_overrides FOR SELECT USING (
  (tenant_id = app_tenant_id() AND app_is_member()) OR app_platform_has('platform.tenants.read'));
--> statement-breakpoint
CREATE POLICY tenant_entitlement_overrides_write ON tenant_entitlement_overrides FOR ALL
  USING (app_platform_has('platform.subscriptions.manage'))
  WITH CHECK (app_platform_has('platform.subscriptions.manage'));
--> statement-breakpoint

ALTER TABLE platform_staff ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Staff are granted from the command line only; through the API a user sees only their own row.
CREATE POLICY platform_staff_select ON platform_staff FOR SELECT USING (user_id = app_user_id());
--> statement-breakpoint

ALTER TABLE support_access_grants ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY support_access_grants_select ON support_access_grants FOR SELECT USING (
  staff_user_id = app_user_id() OR app_platform_has('platform.tenants.read')
  OR (tenant_id = app_tenant_id() AND app_has_permission('audit.read')));
--> statement-breakpoint
CREATE POLICY support_access_grants_insert ON support_access_grants FOR INSERT WITH CHECK (
  staff_user_id = app_user_id() AND app_platform_has('platform.support.access') AND revoked_at IS NULL);
--> statement-breakpoint
CREATE POLICY support_access_grants_update ON support_access_grants FOR UPDATE
  USING ((staff_user_id = app_user_id() AND app_platform_has('platform.support.access'))
         OR app_platform_has('platform.tenants.manage'))
  WITH CHECK ((staff_user_id = app_user_id() AND app_platform_has('platform.support.access'))
         OR app_platform_has('platform.tenants.manage'));
--> statement-breakpoint
-- A grant only ends: its tenant, staff member, reason and expiry never change, and it is never reopened.
CREATE FUNCTION app_guard_support_grant() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.staff_user_id <> OLD.staff_user_id OR NEW.reason <> OLD.reason
     OR NEW.expires_at <> OLD.expires_at OR NEW.created_at <> OLD.created_at
     OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'a support grant can only be revoked';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER support_access_grants_guard BEFORE UPDATE ON support_access_grants
  FOR EACH ROW EXECUTE FUNCTION app_guard_support_grant();
--> statement-breakpoint

-- Catalog (members read; catalog.manage writes while the plan includes inventory) -------------
ALTER TABLE product_categories ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY product_categories_select ON product_categories FOR SELECT
  USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY product_categories_insert ON product_categories FOR INSERT WITH CHECK (
  tenant_id = app_tenant_id() AND app_has_permission('catalog.manage') AND app_has_feature('inventory'));
--> statement-breakpoint
CREATE POLICY product_categories_update ON product_categories FOR UPDATE
  USING (tenant_id = app_tenant_id() AND app_has_permission('catalog.manage') AND app_has_feature('inventory'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('catalog.manage') AND app_has_feature('inventory'));
--> statement-breakpoint

ALTER TABLE products ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY products_select ON products FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY products_insert ON products FOR INSERT WITH CHECK (
  tenant_id = app_tenant_id() AND app_has_permission('catalog.manage') AND app_has_feature('inventory'));
--> statement-breakpoint
CREATE POLICY products_update ON products FOR UPDATE
  USING (tenant_id = app_tenant_id() AND app_has_permission('catalog.manage') AND app_has_feature('inventory'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('catalog.manage') AND app_has_feature('inventory'));
--> statement-breakpoint

ALTER TABLE product_variants ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY product_variants_select ON product_variants FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY product_variants_insert ON product_variants FOR INSERT WITH CHECK (
  tenant_id = app_tenant_id() AND app_has_permission('catalog.manage') AND app_has_feature('inventory'));
--> statement-breakpoint
CREATE POLICY product_variants_update ON product_variants FOR UPDATE
  USING (tenant_id = app_tenant_id() AND app_has_permission('catalog.manage') AND app_has_feature('inventory'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('catalog.manage') AND app_has_feature('inventory'));
--> statement-breakpoint

ALTER TABLE product_barcodes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY product_barcodes_select ON product_barcodes FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY product_barcodes_insert ON product_barcodes FOR INSERT WITH CHECK (
  tenant_id = app_tenant_id() AND app_has_permission('catalog.manage') AND app_has_feature('inventory'));
--> statement-breakpoint
CREATE POLICY product_barcodes_delete ON product_barcodes FOR DELETE USING (
  tenant_id = app_tenant_id() AND app_has_permission('catalog.manage') AND app_has_feature('inventory'));
--> statement-breakpoint

ALTER TABLE variant_branch_prices ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY variant_branch_prices_select ON variant_branch_prices FOR SELECT
  USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY variant_branch_prices_write ON variant_branch_prices FOR ALL
  USING (tenant_id = app_tenant_id() AND app_has_permission('catalog.manage') AND app_has_feature('inventory')
         AND app_branch_visible(branch_id))
  WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('catalog.manage') AND app_has_feature('inventory')
         AND app_branch_visible(branch_id));
--> statement-breakpoint

ALTER TABLE product_images ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY product_images_select ON product_images FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY product_images_write ON product_images FOR ALL
  USING (tenant_id = app_tenant_id() AND app_has_permission('catalog.manage') AND app_has_feature('inventory'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('catalog.manage') AND app_has_feature('inventory'));
--> statement-breakpoint

-- updated_at --------------------------------------------------------------------------------------
CREATE TRIGGER subscription_plans_touch BEFORE UPDATE ON subscription_plans FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER tenant_subscriptions_touch BEFORE UPDATE ON tenant_subscriptions FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER product_categories_touch BEFORE UPDATE ON product_categories FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER products_touch BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER product_variants_touch BEFORE UPDATE ON product_variants FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER variant_branch_prices_touch BEFORE UPDATE ON variant_branch_prices FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
