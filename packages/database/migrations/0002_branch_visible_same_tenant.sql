-- Fix: app_branch_visible returned true for the owner and all-branch members for any branch id,
-- including another tenant's. RLS policies were unaffected (they also check tenant_id), but the
-- X-Branch-Id header check relied on the function alone. The branch must now be in the current tenant.
CREATE OR REPLACE FUNCTION app_branch_visible(p_branch uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM memberships m
    JOIN branches b ON b.id = p_branch AND b.tenant_id = m.tenant_id
    WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id() AND m.status = 'active'
      AND (m.is_owner OR m.all_branches OR EXISTS (
        SELECT 1 FROM membership_branches mb WHERE mb.membership_id = m.id AND mb.branch_id = p_branch)))
$$;
