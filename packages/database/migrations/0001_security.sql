-- Grants, row-level security, guards and privileged functions for Milestone 1 (ADR-003).
-- The API and worker connect as abos_app (no superuser, no BYPASSRLS). Custom errors use
-- SQLSTATE AB000 with the API error code as the message; the API maps them.

-- Context helpers ---------------------------------------------------------------------------------
CREATE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;
--> statement-breakpoint
CREATE FUNCTION app_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;
--> statement-breakpoint
-- The caller's active membership in the current tenant, or null.
CREATE FUNCTION app_membership_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT m.id FROM memberships m
  WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id() AND m.status = 'active'
$$;
--> statement-breakpoint
CREATE FUNCTION app_is_member() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT app_membership_id() IS NOT NULL $$;
--> statement-breakpoint
CREATE FUNCTION app_is_member_of(p_tenant uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM memberships m
    WHERE m.tenant_id = p_tenant AND m.user_id = app_user_id() AND m.status = 'active')
$$;
--> statement-breakpoint
CREATE FUNCTION app_is_owner() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM memberships m
    WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id() AND m.status = 'active' AND m.is_owner)
$$;
--> statement-breakpoint
-- The caller's permissions in the current tenant. The owner has every permission.
CREATE FUNCTION app_my_permissions() RETURNS SETOF text LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT p.key FROM permissions p WHERE app_is_owner()
  UNION
  SELECT rp.permission_key
  FROM memberships m
  JOIN membership_roles mr ON mr.membership_id = m.id
  JOIN role_permissions rp ON rp.role_id = mr.role_id
  WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id() AND m.status = 'active'
$$;
--> statement-breakpoint
CREATE FUNCTION app_has_permission(p_permission text) RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT EXISTS (SELECT 1 FROM app_my_permissions() AS k WHERE k = p_permission) $$;
--> statement-breakpoint
-- Branch scoping: the owner and all-branch members see every branch; others see their assigned ones.
CREATE FUNCTION app_branch_visible(p_branch uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM memberships m
    WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id() AND m.status = 'active'
      AND (m.is_owner OR m.all_branches OR EXISTS (
        SELECT 1 FROM membership_branches mb WHERE mb.membership_id = m.id AND mb.branch_id = p_branch)))
$$;
--> statement-breakpoint

-- Grants --------------------------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO abos_app;
--> statement-breakpoint
-- Identity tables have no tenant_id and no RLS; only the identity module queries them (ADR-015).
GRANT SELECT, INSERT, UPDATE, DELETE ON users, sessions, refresh_tokens, user_tokens, mfa_recovery_codes, idempotency_keys TO abos_app;
--> statement-breakpoint
GRANT SELECT ON permissions, system_roles, system_role_permissions TO abos_app;
--> statement-breakpoint
GRANT SELECT, UPDATE ON tenants TO abos_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON branches, warehouses, invitations TO abos_app;
--> statement-breakpoint
GRANT SELECT, UPDATE, DELETE ON memberships TO abos_app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON membership_branches, membership_roles, role_permissions TO abos_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON roles TO abos_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON audit_logs TO abos_app;
--> statement-breakpoint
GRANT INSERT ON outbox_events TO abos_app;
--> statement-breakpoint

-- Row-level security ------------------------------------------------------------------------------
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenants_select ON tenants FOR SELECT USING (app_is_member_of(id));
--> statement-breakpoint
CREATE POLICY tenants_update ON tenants FOR UPDATE
  USING (id = app_tenant_id() AND app_has_permission('tenant.settings.manage'))
  WITH CHECK (id = app_tenant_id() AND app_has_permission('tenant.settings.manage'));
--> statement-breakpoint

ALTER TABLE branches ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY branches_select ON branches FOR SELECT USING (
  tenant_id = app_tenant_id() AND app_is_member()
  AND (app_branch_visible(id) OR app_has_permission('branches.manage')));
--> statement-breakpoint
CREATE POLICY branches_insert ON branches FOR INSERT
  WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('branches.manage'));
--> statement-breakpoint
CREATE POLICY branches_update ON branches FOR UPDATE
  USING (tenant_id = app_tenant_id() AND app_has_permission('branches.manage'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('branches.manage'));
--> statement-breakpoint

ALTER TABLE warehouses ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY warehouses_select ON warehouses FOR SELECT USING (
  tenant_id = app_tenant_id() AND app_is_member()
  AND (branch_id IS NULL OR app_branch_visible(branch_id) OR app_has_permission('warehouses.manage')));
--> statement-breakpoint
CREATE POLICY warehouses_insert ON warehouses FOR INSERT
  WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('warehouses.manage'));
--> statement-breakpoint
CREATE POLICY warehouses_update ON warehouses FOR UPDATE
  USING (tenant_id = app_tenant_id() AND app_has_permission('warehouses.manage'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('warehouses.manage'));
--> statement-breakpoint

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY memberships_select ON memberships FOR SELECT USING (
  user_id = app_user_id()
  OR (tenant_id = app_tenant_id() AND (app_has_permission('members.read') OR app_has_permission('members.manage'))));
--> statement-breakpoint
CREATE POLICY memberships_update ON memberships FOR UPDATE
  USING (tenant_id = app_tenant_id() AND app_has_permission('members.manage'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('members.manage'));
--> statement-breakpoint
CREATE POLICY memberships_delete ON memberships FOR DELETE
  USING (tenant_id = app_tenant_id() AND app_has_permission('members.manage'));
--> statement-breakpoint

ALTER TABLE membership_branches ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY membership_branches_select ON membership_branches FOR SELECT USING (
  tenant_id = app_tenant_id() AND (membership_id = app_membership_id()
    OR app_has_permission('members.read') OR app_has_permission('members.manage')));
--> statement-breakpoint
CREATE POLICY membership_branches_insert ON membership_branches FOR INSERT
  WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('members.manage'));
--> statement-breakpoint
CREATE POLICY membership_branches_delete ON membership_branches FOR DELETE
  USING (tenant_id = app_tenant_id() AND app_has_permission('members.manage'));
--> statement-breakpoint

ALTER TABLE membership_roles ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY membership_roles_select ON membership_roles FOR SELECT USING (
  tenant_id = app_tenant_id() AND (membership_id = app_membership_id()
    OR app_has_permission('members.read') OR app_has_permission('members.manage')));
--> statement-breakpoint
CREATE POLICY membership_roles_insert ON membership_roles FOR INSERT
  WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('members.manage'));
--> statement-breakpoint
CREATE POLICY membership_roles_delete ON membership_roles FOR DELETE
  USING (tenant_id = app_tenant_id() AND app_has_permission('members.manage'));
--> statement-breakpoint

ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY roles_select ON roles FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY roles_insert ON roles FOR INSERT
  WITH CHECK (tenant_id = app_tenant_id() AND NOT is_system AND app_has_permission('roles.manage'));
--> statement-breakpoint
CREATE POLICY roles_update ON roles FOR UPDATE
  USING (tenant_id = app_tenant_id() AND NOT is_system AND app_has_permission('roles.manage'))
  WITH CHECK (tenant_id = app_tenant_id() AND NOT is_system AND app_has_permission('roles.manage'));
--> statement-breakpoint
CREATE POLICY roles_delete ON roles FOR DELETE
  USING (tenant_id = app_tenant_id() AND NOT is_system AND app_has_permission('roles.manage'));
--> statement-breakpoint

ALTER TABLE role_permissions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY role_permissions_select ON role_permissions FOR SELECT USING (tenant_id = app_tenant_id() AND app_is_member());
--> statement-breakpoint
CREATE POLICY role_permissions_insert ON role_permissions FOR INSERT WITH CHECK (
  tenant_id = app_tenant_id() AND app_has_permission('roles.manage')
  AND EXISTS (SELECT 1 FROM roles r WHERE r.id = role_id AND NOT r.is_system));
--> statement-breakpoint
CREATE POLICY role_permissions_delete ON role_permissions FOR DELETE USING (
  tenant_id = app_tenant_id() AND app_has_permission('roles.manage')
  AND EXISTS (SELECT 1 FROM roles r WHERE r.id = role_id AND NOT r.is_system));
--> statement-breakpoint

ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY invitations_all ON invitations FOR ALL
  USING (tenant_id = app_tenant_id() AND app_has_permission('members.manage'))
  WITH CHECK (tenant_id = app_tenant_id() AND app_has_permission('members.manage'));
--> statement-breakpoint

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY audit_logs_select ON audit_logs FOR SELECT
  USING (tenant_id = app_tenant_id() AND app_has_permission('audit.read'));
--> statement-breakpoint
CREATE POLICY audit_logs_insert ON audit_logs FOR INSERT
  WITH CHECK (tenant_id IS NULL OR (tenant_id = app_tenant_id() AND app_is_member()));
--> statement-breakpoint

ALTER TABLE outbox_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY outbox_events_insert ON outbox_events FOR INSERT
  WITH CHECK (tenant_id IS NULL OR (tenant_id = app_tenant_id() AND app_is_member()));
--> statement-breakpoint

-- Guards ------------------------------------------------------------------------------------------
CREATE FUNCTION app_touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;
--> statement-breakpoint
CREATE TRIGGER users_touch BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER tenants_touch BEFORE UPDATE ON tenants FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER branches_touch BEFORE UPDATE ON branches FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER warehouses_touch BEFORE UPDATE ON warehouses FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER memberships_touch BEFORE UPDATE ON memberships FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint
CREATE TRIGGER roles_touch BEFORE UPDATE ON roles FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint

-- Tenant, user and code never change on a tenant row's children; slugs never change.
CREATE FUNCTION app_guard_tenant_immutables() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'tenants' THEN
    IF NEW.slug <> OLD.slug THEN
      RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'slug cannot change';
    END IF;
  ELSIF NEW.tenant_id <> OLD.tenant_id OR NEW.code <> OLD.code THEN
    RAISE EXCEPTION 'validation_failed' USING ERRCODE = 'AB000', DETAIL = 'tenant and code cannot change';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER tenants_guard BEFORE UPDATE ON tenants FOR EACH ROW EXECUTE FUNCTION app_guard_tenant_immutables();
--> statement-breakpoint
CREATE TRIGGER branches_guard BEFORE UPDATE ON branches FOR EACH ROW EXECUTE FUNCTION app_guard_tenant_immutables();
--> statement-breakpoint
CREATE TRIGGER warehouses_guard BEFORE UPDATE ON warehouses FOR EACH ROW EXECUTE FUNCTION app_guard_tenant_immutables();
--> statement-breakpoint

-- The owner membership cannot be demoted, suspended or removed, and memberships never move.
CREATE FUNCTION app_guard_membership() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.is_owner AND EXISTS (SELECT 1 FROM tenants t WHERE t.id = OLD.tenant_id) THEN
      RAISE EXCEPTION 'cannot_change_owner' USING ERRCODE = 'AB000';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.user_id <> OLD.user_id OR NEW.is_owner <> OLD.is_owner
     OR (OLD.is_owner AND (NEW.status <> 'active' OR NOT NEW.all_branches)) THEN
    RAISE EXCEPTION 'cannot_change_owner' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER memberships_guard BEFORE UPDATE OR DELETE ON memberships FOR EACH ROW EXECUTE FUNCTION app_guard_membership();
--> statement-breakpoint

-- No privilege escalation: through the application role, nobody but the owner can grant a role or a
-- permission they do not hold themselves. The API checks the same rule first (defense in depth).
CREATE FUNCTION app_guard_grant() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'abos_app' OR app_is_owner() THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'membership_roles' THEN
    IF EXISTS (SELECT rp.permission_key FROM role_permissions rp WHERE rp.role_id = NEW.role_id
               EXCEPT SELECT * FROM app_my_permissions()) THEN
      RAISE EXCEPTION 'role_escalation' USING ERRCODE = 'AB000';
    END IF;
  ELSIF NOT app_has_permission(NEW.permission_key) THEN
    RAISE EXCEPTION 'role_escalation' USING ERRCODE = 'AB000';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER membership_roles_guard BEFORE INSERT ON membership_roles FOR EACH ROW EXECUTE FUNCTION app_guard_grant();
--> statement-breakpoint
CREATE TRIGGER role_permissions_guard BEFORE INSERT ON role_permissions FOR EACH ROW EXECUTE FUNCTION app_guard_grant();
--> statement-breakpoint

-- Audit rows are never changed.
CREATE FUNCTION app_guard_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'AB000'; END $$;
--> statement-breakpoint
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE ON audit_logs FOR EACH ROW EXECUTE FUNCTION app_guard_append_only();
--> statement-breakpoint

-- Privileged operations ---------------------------------------------------------------------------
-- Creating a tenant: the caller becomes owner; system roles, a first branch and its store are added.
CREATE FUNCTION app_create_tenant(
  p_name text, p_slug text, p_country text, p_currency text, p_timezone text,
  p_branch_code text, p_branch_name text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user uuid := app_user_id();
  v_tenant uuid;
  v_branch uuid;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'AB000'; END IF;
  IF NOT EXISTS (SELECT 1 FROM users u WHERE u.id = v_user AND u.status = 'active' AND u.email_verified_at IS NOT NULL) THEN
    RAISE EXCEPTION 'email_not_verified' USING ERRCODE = 'AB000';
  END IF;
  IF EXISTS (SELECT 1 FROM tenants t WHERE t.slug = p_slug) THEN
    RAISE EXCEPTION 'slug_taken' USING ERRCODE = 'AB000';
  END IF;

  INSERT INTO tenants (name, slug, country, base_currency, timezone, created_by)
  VALUES (p_name, p_slug, p_country, p_currency, p_timezone, v_user) RETURNING id INTO v_tenant;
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
  RETURN v_tenant;
END $$;
--> statement-breakpoint

-- Accepting an invitation: the signed-in user's verified email must match the invitation's.
CREATE FUNCTION app_accept_invitation(p_token_hash text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user uuid := app_user_id();
  v_inv invitations%ROWTYPE;
  v_email text;
  v_membership uuid;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING ERRCODE = 'AB000'; END IF;
  SELECT * INTO v_inv FROM invitations WHERE token_hash = p_token_hash FOR UPDATE;
  IF NOT FOUND OR v_inv.status <> 'pending' OR v_inv.expires_at < now() THEN
    RAISE EXCEPTION 'token_invalid' USING ERRCODE = 'AB000';
  END IF;
  SELECT u.email INTO v_email FROM users u WHERE u.id = v_user AND u.email_verified_at IS NOT NULL AND u.status = 'active';
  IF v_email IS NULL THEN RAISE EXCEPTION 'email_not_verified' USING ERRCODE = 'AB000'; END IF;
  IF v_email <> v_inv.email THEN RAISE EXCEPTION 'invitation_email_mismatch' USING ERRCODE = 'AB000'; END IF;
  IF EXISTS (SELECT 1 FROM memberships m WHERE m.tenant_id = v_inv.tenant_id AND m.user_id = v_user) THEN
    RAISE EXCEPTION 'already_member' USING ERRCODE = 'AB000';
  END IF;

  INSERT INTO memberships (tenant_id, user_id, all_branches) VALUES (v_inv.tenant_id, v_user, v_inv.all_branches)
    RETURNING id INTO v_membership;
  INSERT INTO membership_roles (tenant_id, membership_id, role_id)
    SELECT v_inv.tenant_id, v_membership, r.id FROM roles r WHERE r.tenant_id = v_inv.tenant_id AND r.id = ANY (v_inv.role_ids);
  INSERT INTO membership_branches (tenant_id, membership_id, branch_id)
    SELECT v_inv.tenant_id, v_membership, b.id FROM branches b WHERE b.tenant_id = v_inv.tenant_id AND b.id = ANY (v_inv.branch_ids);
  UPDATE invitations SET status = 'accepted', accepted_by = v_user, accepted_at = now() WHERE id = v_inv.id;
  RETURN v_inv.tenant_id;
END $$;
--> statement-breakpoint

-- What an invitation link shows before sign-in: business name, address it was sent to, expiry.
CREATE FUNCTION app_invitation_preview(p_token_hash text)
RETURNS TABLE (tenant_name text, email text, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.name, i.email, i.expires_at FROM invitations i JOIN tenants t ON t.id = i.tenant_id
  WHERE i.token_hash = p_token_hash AND i.status = 'pending' AND i.expires_at > now()
$$;
--> statement-breakpoint

-- Outbox relay (ADR-005): claim a batch with a lease, then mark published or failed.
CREATE FUNCTION app_outbox_claim(p_limit int, p_lease_seconds int)
RETURNS TABLE (id uuid, tenant_id uuid, type text, payload jsonb, attempts int)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE outbox_events o
  SET available_at = now() + make_interval(secs => p_lease_seconds), attempts = o.attempts + 1
  WHERE o.id IN (
    SELECT e.id FROM outbox_events e
    WHERE e.published_at IS NULL AND e.available_at <= now()
    ORDER BY e.id LIMIT p_limit FOR UPDATE SKIP LOCKED)
  RETURNING o.id, o.tenant_id, o.type, o.payload, o.attempts
$$;
--> statement-breakpoint
CREATE FUNCTION app_outbox_mark_published(p_ids uuid[]) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE outbox_events SET published_at = now(), last_error = NULL WHERE id = ANY (p_ids)
$$;
--> statement-breakpoint
CREATE FUNCTION app_outbox_mark_failed(p_id uuid, p_error text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE outbox_events SET last_error = left(p_error, 2000) WHERE id = p_id
$$;
--> statement-breakpoint

REVOKE EXECUTE ON FUNCTION app_create_tenant(text, text, text, text, text, text, text), app_accept_invitation(text),
  app_invitation_preview(text), app_outbox_claim(int, int), app_outbox_mark_published(uuid[]),
  app_outbox_mark_failed(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_create_tenant(text, text, text, text, text, text, text), app_accept_invitation(text),
  app_invitation_preview(text), app_outbox_claim(int, int), app_outbox_mark_published(uuid[]),
  app_outbox_mark_failed(uuid, text) TO abos_app;
